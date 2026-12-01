import {
	appendFile,
	mkdir,
	mkdtemp,
	rm,
	symlink,
	truncate,
	utimes,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	claudeTokenReader,
	codexTokenReader,
	countedTokens,
	localPeriods,
	type Periods,
	readTokensByModel,
	type TokenCounts,
	type TokenEntry,
	tokensByModel,
} from "../src/index.js";
import { nodeFiles } from "../src/node.js";

function counts(
	input: number,
	output = 0,
	cacheWrite = 0,
	cacheRead = 0,
): TokenCounts {
	return { input, output, cacheWrite, cacheRead };
}

describe("countedTokens", () => {
	it("adds input, output and cache writes, not cache reads", () => {
		expect(countedTokens(counts(2, 1015, 11267, 31920))).toBe(12284);
	});
});

describe("localPeriods", () => {
	/** Unix seconds of a local date and time. */
	const local = (day: number, hour: number, minute = 0) =>
		new Date(2026, 10, day, hour, minute).getTime() / 1000;

	it("starts today at local midnight and the week on Monday", () => {
		// Tuesday 1 Dec 2026 → Monday 30 Nov.
		const tuesday = new Date(2026, 11, 1, 15, 30).getTime() / 1000;
		expect(localPeriods(tuesday)).toEqual({
			dayStart: new Date(2026, 11, 1).getTime() / 1000,
			weekStart: local(30, 0),
		});
	});

	it("counts Sunday in the week that started six days earlier", () => {
		expect(localPeriods(local(29, 23, 59))).toEqual({
			dayStart: local(29, 0),
			weekStart: local(23, 0),
		});
	});

	it("starts a new week at Monday 00:00", () => {
		expect(localPeriods(local(30, 0))).toEqual({
			dayStart: local(30, 0),
			weekStart: local(30, 0),
		});
	});
});

const PERIODS: Periods = { dayStart: 1000, weekStart: 100 };
const NOT_AFTER = 2000;

function entry(
	at: number,
	model: string,
	c: TokenCounts,
	key: string | null = null,
): TokenEntry {
	return { at, model, counts: c, key };
}

describe("tokensByModel", () => {
	it("sums each model for today and the week", () => {
		const rows = tokensByModel(
			[
				entry(500, "a", counts(1, 2, 3, 4)),
				entry(1500, "a", counts(10, 20, 30, 40)),
				entry(1500, "b", counts(5)),
			],
			PERIODS,
			NOT_AFTER,
		);
		expect(rows).toEqual([
			{
				model: "a",
				today: counts(10, 20, 30, 40),
				week: counts(11, 22, 33, 44),
			},
			{ model: "b", today: counts(5), week: counts(5) },
		]);
	});

	it("ignores entries before the week and after notAfter, keeps the edges", () => {
		const rows = tokensByModel(
			[
				entry(99, "a", counts(1)),
				entry(100, "a", counts(10)),
				entry(2000, "a", counts(100)),
				entry(2001, "a", counts(1000)),
			],
			PERIODS,
			NOT_AFTER,
		);
		expect(rows).toEqual([
			{ model: "a", today: counts(100), week: counts(110) },
		]);
	});

	it("counts a reply logged several times once, with its highest counts", () => {
		const rows = tokensByModel(
			[
				entry(1500, "a", counts(1, 10, 100, 0), "r1"),
				entry(1501, "a", counts(1, 40, 100, 0), "r1"),
				entry(1502, "a", counts(1, 20, 100, 7), "r1"),
				entry(1500, "a", counts(1), "r2"),
			],
			PERIODS,
			NOT_AFTER,
		);
		expect(rows[0]?.week).toEqual(counts(2, 40, 100, 7));
	});

	it("counts every entry without a key", () => {
		const rows = tokensByModel(
			[entry(1500, "a", counts(1)), entry(1500, "a", counts(1))],
			PERIODS,
			NOT_AFTER,
		);
		expect(rows[0]?.week).toEqual(counts(2));
	});

	it("sorts by the week's counted tokens, then by name", () => {
		const rows = tokensByModel(
			[
				entry(500, "small", counts(1)),
				// Most cache reads, but cache reads aren't counted.
				entry(500, "cached", counts(0, 0, 0, 1e6)),
				entry(500, "big", counts(0, 50)),
				entry(500, "b-tie", counts(1)),
			],
			PERIODS,
			NOT_AFTER,
		);
		expect(rows.map((r) => r.model)).toEqual([
			"big",
			"b-tie",
			"small",
			"cached",
		]);
	});

	it("returns no rows for no entries", () => {
		expect(tokensByModel([], PERIODS, NOT_AFTER)).toEqual([]);
	});
});

// Local noon, so an hour earlier is "today" in every time zone.
const NOW = new Date(2026, 11, 1, 12).getTime() / 1000;
const HOUR_AGO = new Date((NOW - 3600) * 1000).toISOString();

function claudeLine(id: string, output: number, timestamp = HOUR_AGO) {
	return `${JSON.stringify({
		type: "assistant",
		timestamp,
		requestId: `req_${id}`,
		message: {
			id,
			model: "claude-opus-5-5",
			usage: { input_tokens: 1, output_tokens: output },
		},
	})}\n`;
}

describe("TokenLogReader with real files", () => {
	let dir: string;
	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), "tokens-"));
		await mkdir(join(dir, "project"));
	});
	afterEach(async () => {
		await rm(dir, { recursive: true, force: true });
	});

	const since = NOW - 86400;
	const outputs = (entries: TokenEntry[]) =>
		entries.map((e) => e.counts.output);

	it("reads only what was added since the last call", async () => {
		const path = join(dir, "project", "s.jsonl");
		await writeFile(path, claudeLine("m1", 10));
		const readLines = vi.spyOn(nodeFiles, "readLines");
		const reader = claudeTokenReader(nodeFiles);

		expect(outputs(await reader.read([dir], since))).toEqual([10]);
		await appendFile(path, claudeLine("m2", 20));
		expect(outputs(await reader.read([dir], since))).toEqual([10, 20]);
		expect(readLines.mock.calls.map((call) => call[1])).toEqual([
			0,
			Buffer.byteLength(claudeLine("m1", 10)),
		]);
		readLines.mockRestore();
	});

	it("doesn't read an unchanged file again", async () => {
		await writeFile(join(dir, "project", "s.jsonl"), claudeLine("m1", 10));
		const reader = claudeTokenReader(nodeFiles);
		await reader.read([dir], since);
		const readLines = vi.spyOn(nodeFiles, "readLines");
		expect(outputs(await reader.read([dir], since))).toEqual([10]);
		expect(readLines).not.toHaveBeenCalled();
		readLines.mockRestore();
	});

	it("waits for a line that is still being written", async () => {
		const path = join(dir, "project", "s.jsonl");
		const line = claudeLine("m1", 10);
		// Cut inside a two-byte character too.
		const withAccent = line.replace('"type"', '"note":"é","type"');
		const bytes = Buffer.from(withAccent);
		const cut = bytes.indexOf(Buffer.from("é")) + 1;
		await writeFile(path, bytes.subarray(0, cut));
		const reader = claudeTokenReader(nodeFiles);
		expect(await reader.read([dir], since)).toEqual([]);
		await appendFile(path, bytes.subarray(cut));
		expect(outputs(await reader.read([dir], since))).toEqual([10]);
	});

	it("reads a file again from the start when it got smaller", async () => {
		const path = join(dir, "project", "s.jsonl");
		await writeFile(path, claudeLine("m1", 10) + claudeLine("m2", 20));
		const reader = claudeTokenReader(nodeFiles);
		await reader.read([dir], since);
		await truncate(path, 0);
		await writeFile(path, claudeLine("m3", 30));
		expect(outputs(await reader.read([dir], since))).toEqual([30]);
	});

	it("forgets a removed file and skips files untouched since `since`", async () => {
		const removed = join(dir, "project", "a.jsonl");
		const old = join(dir, "project", "b.jsonl");
		await writeFile(removed, claudeLine("m1", 10));
		await writeFile(old, claudeLine("m2", 20));
		const reader = claudeTokenReader(nodeFiles);
		expect(outputs(await reader.read([dir], since))).toEqual([10, 20]);

		await rm(removed);
		await utimes(old, since - 10, since - 10);
		const readLines = vi.spyOn(nodeFiles, "readLines");
		expect(await reader.read([dir], since)).toEqual([]);
		expect(readLines).not.toHaveBeenCalled();
		readLines.mockRestore();
	});

	it("drops entries older than `since`", async () => {
		await writeFile(
			join(dir, "project", "s.jsonl"),
			claudeLine("m1", 10, "2026-11-01T00:00:00Z") + claudeLine("m2", 20),
		);
		const reader = claudeTokenReader(nodeFiles);
		expect(outputs(await reader.read([dir], since))).toEqual([20]);
	});

	it("reads only .jsonl files, and doesn't follow symbolic links", async () => {
		const outside = await mkdtemp(join(tmpdir(), "outside-"));
		try {
			await writeFile(join(outside, "x.jsonl"), claudeLine("m9", 99));
			await symlink(
				join(outside, "x.jsonl"),
				join(dir, "project", "link.jsonl"),
			);
			await writeFile(join(dir, "project", "notes.txt"), claudeLine("m8", 88));
			await writeFile(join(dir, "project", "s.jsonl"), claudeLine("m1", 10));
			const reader = claudeTokenReader(nodeFiles);
			expect(outputs(await reader.read([dir], since))).toEqual([10]);
		} finally {
			await rm(outside, { recursive: true, force: true });
		}
	});

	it("keeps each Codex log's model across appended stretches", async () => {
		const path = join(dir, "rollout.jsonl");
		const usage = (output: number) => ({
			input_tokens: 1,
			output_tokens: output,
		});
		const tc = (output: number, total: number) =>
			`${JSON.stringify({
				timestamp: HOUR_AGO,
				type: "event_msg",
				payload: {
					type: "token_count",
					info: {
						last_token_usage: usage(output),
						total_token_usage: usage(total),
					},
				},
			})}\n`;
		await writeFile(
			path,
			`${JSON.stringify({ type: "turn_context", payload: { model: "gpt-6.2-sol" } })}\n${tc(5, 5)}`,
		);
		const reader = codexTokenReader(nodeFiles);
		await reader.read([dir], since);
		await appendFile(path, tc(5, 5) + tc(7, 12));
		const entries = await reader.read([dir], since);
		expect(entries.map((e) => [e.model, e.counts.output])).toEqual([
			["gpt-6.2-sol", 5],
			["gpt-6.2-sol", 7],
		]);
	});

	it("runs calls one at a time, so concurrent calls don't read a stretch twice", async () => {
		const path = join(dir, "project", "s.jsonl");
		await writeFile(path, claudeLine("m1", 10));
		const reader = claudeTokenReader(nodeFiles);
		await reader.read([dir], since);
		await appendFile(path, claudeLine("m2", 20));
		const [a, b] = await Promise.all([
			reader.read([dir], since),
			reader.read([dir], since),
		]);
		expect(outputs(a)).toEqual([10, 20]);
		expect(outputs(b)).toEqual([10, 20]);
	});

	it("gives an empty list for a missing folder", async () => {
		const reader = claudeTokenReader(nodeFiles);
		expect(await reader.read([join(dir, "missing")], since)).toEqual([]);
	});

	it("sums the logs per model with readTokensByModel", async () => {
		await writeFile(
			join(dir, "project", "s.jsonl"),
			claudeLine("m1", 10) + claudeLine("m1", 10) + claudeLine("m2", 20),
		);
		const rows = await readTokensByModel(
			claudeTokenReader(nodeFiles),
			[dir],
			NOW,
		);
		expect(rows).toEqual([
			{
				model: "claude-opus-5-5",
				today: counts(2, 30),
				week: counts(2, 30),
			},
		]);
	});
});
