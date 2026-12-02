import {
	appendFile,
	chmod,
	mkdir,
	mkdtemp,
	rename,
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
	codexLogDirs,
	codexTokenReader,
	countedTokens,
	localPeriods,
	MAX_READ_BYTES,
	type Periods,
	readTokensByModel,
	type TokenCounts,
	type TokenEntry,
	TokenLogReader,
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

	it("counts a reply at its earliest copy's time, whatever the order", () => {
		const before = entry(999, "a", counts(1, 10), "r1");
		const after = entry(1001, "a", counts(1, 30), "r1");
		for (const order of [
			[before, after],
			[after, before],
		]) {
			const rows = tokensByModel(order, PERIODS, NOT_AFTER);
			expect(rows).toEqual([
				{ model: "a", today: counts(0), week: counts(1, 30) },
			]);
		}
	});

	it("leaves out a reply whose first copy is before the week", () => {
		const rows = tokensByModel(
			[entry(1500, "a", counts(1), "r1"), entry(99, "a", counts(1), "r1")],
			PERIODS,
			NOT_AFTER,
		);
		expect(rows).toEqual([]);
	});

	it("doesn't let a future-dated copy add its counts", () => {
		const rows = tokensByModel(
			[
				entry(1500, "a", counts(1, 10), "r1"),
				entry(3000, "a", counts(1, 99), "r1"),
			],
			PERIODS,
			NOT_AFTER,
		);
		expect(rows[0]?.week).toEqual(counts(1, 10));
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
		// Older than the hour kept before `since`.
		await utimes(old, since - 7200, since - 7200);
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

describe("localPeriods across daylight saving (Europe/Rome)", () => {
	const saved = process.env.TZ;
	beforeEach(() => {
		process.env.TZ = "Europe/Rome";
	});
	afterEach(() => {
		process.env.TZ = saved;
	});
	const utc = (iso: string) => Date.parse(iso) / 1000;

	it("on the Sunday summer time ends (25 Oct 2026)", () => {
		// Monday 19 Oct 00:00 CEST = 18 Oct 22:00Z; Sunday 25 Oct 00:00 CEST = 24 Oct 22:00Z.
		expect(localPeriods(utc("2026-10-25T11:00:00Z"))).toEqual({
			dayStart: utc("2026-10-24T22:00:00Z"),
			weekStart: utc("2026-10-18T22:00:00Z"),
		});
	});

	it("on the Monday after (26 Oct 2026, now CET)", () => {
		expect(localPeriods(utc("2026-10-26T10:00:00Z"))).toEqual({
			dayStart: utc("2026-10-25T23:00:00Z"),
			weekStart: utc("2026-10-25T23:00:00Z"),
		});
	});

	it("on the Sunday summer time starts (29 Mar 2026)", () => {
		// Sunday 29 Mar 00:00 CET = 28 Mar 23:00Z; Monday 23 Mar 00:00 CET = 22 Mar 23:00Z.
		expect(localPeriods(utc("2026-03-29T12:00:00Z"))).toEqual({
			dayStart: utc("2026-03-28T23:00:00Z"),
			weekStart: utc("2026-03-22T23:00:00Z"),
		});
	});
});

describe("nodeFiles.readLines", () => {
	let dir: string;
	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), "readlines-"));
	});
	afterEach(async () => {
		await rm(dir, { recursive: true, force: true });
	});

	it("returns whole lines with exact byte offsets, keeping split characters intact", async () => {
		const path = join(dir, "a.jsonl");
		const first = "é first\n";
		const second = "second ü\n";
		const bytes = Buffer.from(first + second);
		// Cut inside ü (two bytes).
		const cut = bytes.lastIndexOf(Buffer.from("ü")) + 1;
		await writeFile(path, bytes.subarray(0, cut));
		const a = await nodeFiles.readLines(path, 0, 1024);
		expect(a.text).toBe(first);
		expect(a.end).toBe(Buffer.byteLength(first));
		const b = await nodeFiles.readLines(path, a.end, 1024);
		expect(b).toMatchObject({ text: "", end: a.end });
		await appendFile(path, bytes.subarray(cut));
		const c = await nodeFiles.readLines(path, a.end, 1024);
		expect(c.text).toBe(second);
		expect(c.end).toBe(bytes.length);
		expect(c.size).toBe(bytes.length);
	});

	it("reads at most about maxBytes, up to the last whole line", async () => {
		const path = join(dir, "a.jsonl");
		await writeFile(path, "aaaa\nbbbb\ncccc\n");
		const r = await nodeFiles.readLines(path, 0, 12);
		expect(r).toMatchObject({ text: "aaaa\nbbbb\n", end: 10 });
	});

	it("skips a line longer than maxBytes, and waits if its end isn't written yet", async () => {
		const path = join(dir, "a.jsonl");
		const long = `${"x".repeat(3000)}`;
		await writeFile(path, long);
		expect(await nodeFiles.readLines(path, 0, 100)).toMatchObject({
			text: "",
			end: 0,
		});
		await appendFile(path, "\nnext\n");
		expect(await nodeFiles.readLines(path, 0, 100)).toMatchObject({
			text: "",
			end: 3001,
		});
		expect(await nodeFiles.readLines(path, 3001, 100)).toMatchObject({
			text: "next\n",
		});
	});

	it("reports the same identity for a file until another replaces it", async () => {
		const path = join(dir, "a.jsonl");
		await writeFile(path, "a\n");
		const before = await nodeFiles.stat(path);
		expect((await nodeFiles.readLines(path, 0, 100)).id).toBe(before.id);
		await writeFile(join(dir, "b.jsonl"), "b\n");
		await rename(join(dir, "b.jsonl"), path);
		expect((await nodeFiles.stat(path)).id).not.toBe(before.id);
	});
});

describe("TokenLogReader edge cases", () => {
	let dir: string;
	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), "tokens-edge-"));
	});
	afterEach(async () => {
		await chmod(dir, 0o700).catch(() => undefined);
		await rm(dir, { recursive: true, force: true });
	});
	const since = NOW - 86400;
	const outputs = (entries: TokenEntry[]) =>
		entries.map((e) => e.counts.output);

	it("reads a file replaced by another of equal or larger size from the start", async () => {
		const path = join(dir, "s.jsonl");
		await writeFile(path, claudeLine("m1", 10));
		const reader = claudeTokenReader(nodeFiles);
		await reader.read([dir], since);
		for (const content of [
			claudeLine("m2", 20),
			claudeLine("m3", 30) + claudeLine("m4", 40),
		]) {
			await writeFile(join(dir, "new.tmp"), content);
			await rename(join(dir, "new.tmp"), path);
			const expected = content.includes("m3") ? [30, 40] : [20];
			expect(outputs(await reader.read([dir], since))).toEqual(expected);
		}
	});

	it("prunes to a narrower range only when the file changed", async () => {
		const path = join(dir, "s.jsonl");
		await writeFile(path, claudeLine("m1", 10));
		const reader = claudeTokenReader(nodeFiles);
		expect(outputs(await reader.read([dir], since))).toEqual([10]);
		// E.g. the clock went back: `until` before the entry (an hour ago).
		const narrow = NOW - 3_601;
		// Unchanged: the cached entries come back as they are, and stay.
		expect(outputs(await reader.read([dir], since, narrow))).toEqual([10]);
		expect(outputs(await reader.read([dir], since))).toEqual([10]);
		// Changed: entries outside the range are pruned before the new lines are read.
		const twoHoursAgo = new Date((NOW - 7_200) * 1000).toISOString();
		await appendFile(path, claudeLine("m2", 20, twoHoursAgo));
		expect(outputs(await reader.read([dir], since, narrow))).toEqual([20]);
	});

	it("starts again when a file shrinks but stays past the last whole line", async () => {
		const path = join(dir, "s.jsonl");
		const partial = '{"type":"assistant","half":';
		await writeFile(path, claudeLine("m1", 10) + partial + "x".repeat(200));
		const reader = claudeTokenReader(nodeFiles);
		expect(outputs(await reader.read([dir], since))).toEqual([10]);
		// Rewritten in place: smaller than before, larger than the first line.
		await writeFile(path, claudeLine("m2", 20) + partial);
		expect(outputs(await reader.read([dir], since))).toEqual([20]);
	});

	it("rejects when a file can't be read, instead of leaving it out", async () => {
		await writeFile(join(dir, "s.jsonl"), claudeLine("m1", 10));
		let failing = true;
		const files = {
			...nodeFiles,
			readLines: async (path: string, offset: number, max: number) => {
				if (failing)
					throw Object.assign(new Error("I/O error"), { code: "EIO" });
				return nodeFiles.readLines(path, offset, max);
			},
		};
		const reader = claudeTokenReader(files);
		await expect(reader.read([dir], since)).rejects.toThrow("I/O error");
		failing = false;
		expect(outputs(await reader.read([dir], since))).toEqual([10]);
	});

	it("skips a file that disappears after listing", async () => {
		await writeFile(join(dir, "s.jsonl"), claudeLine("m1", 10));
		const files = {
			...nodeFiles,
			stat: async () => {
				throw Object.assign(new Error("gone"), { code: "ENOENT" });
			},
		};
		expect(await claudeTokenReader(files).read([dir], since)).toEqual([]);
	});

	it("reads a file replaced between stat and read once more, in the same call", async () => {
		await writeFile(join(dir, "s.jsonl"), claudeLine("m1", 10));
		let swaps = 1;
		const files = {
			...nodeFiles,
			readLines: async (path: string, offset: number, max: number) => {
				const result = await nodeFiles.readLines(path, offset, max);
				return swaps-- > 0 ? { ...result, id: "other" } : result;
			},
		};
		expect(outputs(await claudeTokenReader(files).read([dir], since))).toEqual([
			10,
		]);
	});

	it("rejects when the file keeps being replaced", async () => {
		await writeFile(join(dir, "s.jsonl"), claudeLine("m1", 10));
		const files = {
			...nodeFiles,
			readLines: async (path: string, offset: number, max: number) => ({
				...(await nodeFiles.readLines(path, offset, max)),
				id: "other",
			}),
		};
		await expect(claudeTokenReader(files).read([dir], since)).rejects.toThrow();
	});

	it("reads a file again from the start when rewritten at the same size", async () => {
		const path = join(dir, "s.jsonl");
		await writeFile(path, claudeLine("m1", 10));
		const reader = claudeTokenReader(nodeFiles);
		await reader.read([dir], since);
		await writeFile(path, claudeLine("m2", 20));
		const later = Date.now() / 1000 + 5;
		await utimes(path, later, later);
		expect(outputs(await reader.read([dir], since))).toEqual([20]);
	});

	it("reads a file last written less than an hour before `since`", async () => {
		const path = join(dir, "s.jsonl");
		await writeFile(
			path,
			claudeLine("m1", 10, new Date((since - 60) * 1000).toISOString()),
		);
		await utimes(path, since - 30, since - 30);
		expect(
			outputs(await claudeTokenReader(nodeFiles).read([dir], since)),
		).toEqual([10]);
	});

	it("drops entries dated after `until`", async () => {
		await writeFile(
			join(dir, "s.jsonl"),
			claudeLine("m1", 10) +
				claudeLine("m2", 20, new Date((NOW + 86400) * 1000).toISOString()),
		);
		expect(
			outputs(await claudeTokenReader(nodeFiles).read([dir], since, NOW)),
		).toEqual([10]);
	});

	it("moves with an archived Codex log without counting it twice", async () => {
		const home = join(dir, "codex");
		const active = join(home, "sessions", "2026", "12", "01");
		await mkdir(active, { recursive: true });
		await mkdir(join(home, "archived_sessions"));
		const at = HOUR_AGO;
		const line = (type: string, payload: unknown) =>
			JSON.stringify({ timestamp: at, type, payload });
		await writeFile(
			join(active, "rollout.jsonl"),
			`${[
				line("session_meta", { id: "child" }),
				line("token_usage_record", {
					thread_id: "child",
					session_id: "parent-session",
					response_id: "resp_1",
					usage: { input_tokens: 1, output_tokens: 7 },
				}),
			].join("\n")}\n`,
		);
		const reader = codexTokenReader(nodeFiles);
		const dirs = codexLogDirs(home);
		expect(outputs(await reader.read(dirs, since))).toEqual([7]);
		await rename(
			join(active, "rollout.jsonl"),
			join(home, "archived_sessions", "rollout.jsonl"),
		);
		expect(outputs(await reader.read(dirs, since))).toEqual([7]);
	});

	it("keeps copies up to an hour before `since`, for replies across Monday 00:00", async () => {
		await writeFile(
			join(dir, "s.jsonl"),
			claudeLine("m1", 10, new Date((since - 1800) * 1000).toISOString()) +
				claudeLine("m2", 20, new Date((since - 7200) * 1000).toISOString()),
		);
		expect(
			outputs(await claudeTokenReader(nodeFiles).read([dir], since)),
		).toEqual([10]);
	});

	it("reads a large stretch in several bounded reads", async () => {
		const path = join(dir, "s.jsonl");
		const lines = [10, 20, 30, 40].map((n) => claudeLine(`m${n}`, n));
		await writeFile(path, lines.join(""));
		const sizes: number[] = [];
		const limits: number[] = [];
		const files = {
			...nodeFiles,
			// About one line per read.
			readLines: async (p: string, offset: number, max: number) => {
				limits.push(max);
				const result = await nodeFiles.readLines(
					p,
					offset,
					lines[0]?.length ?? 0,
				);
				sizes.push(result.end - offset);
				return result;
			},
		};
		expect(outputs(await claudeTokenReader(files).read([dir], since))).toEqual([
			10, 20, 30, 40,
		]);
		expect(sizes.length).toBeGreaterThanOrEqual(4);
		expect(new Set(limits)).toEqual(new Set([MAX_READ_BYTES]));
	});

	it("handles more entries than a spread argument list can hold", async () => {
		await writeFile(join(dir, "s.jsonl"), "x\n");
		const many: TokenEntry[] = Array.from({ length: 300_000 }, (_, i) => ({
			at: NOW,
			model: "m",
			counts: counts(1),
			key: `k${i}`,
		}));
		const reader = new TokenLogReader(
			nodeFiles,
			() => many,
			() => null,
		);
		expect(await reader.read([dir], since)).toHaveLength(300_000);
	});
});

describe("TokenLogReader: Codex state across a retry", () => {
	let dir: string;
	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), "tokens-retry-"));
	});
	afterEach(async () => {
		await rm(dir, { recursive: true, force: true });
	});
	const since = NOW - 86400;
	const line = (type: string, payload: unknown) =>
		`${JSON.stringify({ timestamp: HOUR_AGO, type, payload })}\n`;
	const usage = (output: number) => ({
		input_tokens: 1,
		output_tokens: output,
	});
	const summary = (entries: TokenEntry[]) =>
		entries.map((e) => [e.model, e.key, e.counts.output]);

	/** A fork whose own records are of thread "old-owner". */
	const original =
		line("session_meta", { id: "old-owner", forked_from_id: "parent" }) +
		line("turn_context", { model: "gpt-6.2-sol" }) +
		line("token_usage_record", {
			thread_id: "old-owner",
			response_id: "resp_old",
			usage: usage(5),
		});
	/** Not a fork, another owner: an old-format event, then a record. */
	const replacement =
		line("session_meta", { id: "new-owner" }) +
		line("turn_context", { model: "gpt-6.2-astra" }) +
		line("event_msg", {
			type: "token_count",
			info: { last_token_usage: usage(7), total_token_usage: usage(7) },
		}) +
		line("token_usage_record", {
			thread_id: "new-owner",
			response_id: "resp_new",
			usage: usage(9),
		}) +
		line("event_msg", {
			type: "token_count",
			info: { last_token_usage: usage(9), total_token_usage: usage(16) },
		});

	it("gives the same result as a fresh read when the file is replaced mid-update", async () => {
		const path = join(dir, "rollout.jsonl");
		const fresh = join(dir, "fresh", "rollout.jsonl");
		await mkdir(join(dir, "fresh"));
		await writeFile(fresh, replacement);
		const expected = summary(
			await codexTokenReader(nodeFiles).read([join(dir, "fresh")], since),
		);
		expect(expected).toEqual([
			["gpt-6.2-astra", null, 7],
			["gpt-6.2-astra", JSON.stringify(["codex", "new-owner", "resp_new"]), 9],
		]);

		// Read sizes from the longest line (shorter ones would be skipped as
		// over-long) up to the whole file, so each update is replaced after a
		// first read that ends at a different line.
		const longest = Math.max(
			...replacement.split("\n").map((l) => Buffer.byteLength(l) + 1),
		);
		for (const chunkBytes of [
			longest,
			longest + 60,
			longest * 2,
			Buffer.byteLength(replacement),
		]) {
			await writeFile(path, original);
			let replaceAfterFirstChunk = false;
			const files = {
				...nodeFiles,
				listFiles: async () => [path],
				readLines: async (p: string, offset: number) => {
					const result = await nodeFiles.readLines(p, offset, chunkBytes);
					if (replaceAfterFirstChunk) {
						replaceAfterFirstChunk = false;
						await writeFile(join(dir, "next.tmp"), replacement);
						await rename(join(dir, "next.tmp"), path);
					}
					return result;
				},
			};
			const reader = codexTokenReader(files);
			await reader.read([dir], since); // warm: fork state of "old-owner"
			// Enough new lines that this update needs several reads, so the swap
			// lands between two of them.
			await appendFile(
				path,
				line("turn_context", { model: "gpt-6.2-sol" }).repeat(40),
			);
			replaceAfterFirstChunk = true;
			expect(
				summary(await reader.read([dir], since)),
				`chunk ${chunkBytes}`,
			).toEqual(expected);
			expect(summary(await reader.read([dir], since))).toEqual(expected);
		}
	});

	it("starts again when the file shrinks between stat and read", async () => {
		const path = join(dir, "rollout.jsonl");
		await writeFile(path, original);
		let shrinkAfterStat = false;
		const files = {
			...nodeFiles,
			stat: async (p: string) => {
				const result = await nodeFiles.stat(p);
				if (shrinkAfterStat) {
					shrinkAfterStat = false;
					// Same file (same inode), new and shorter content.
					await writeFile(path, line("session_meta", { id: "new-owner" }));
				}
				return result;
			},
		};
		const reader = codexTokenReader(files);
		expect(summary(await reader.read([dir], since))).toHaveLength(1);
		await appendFile(path, line("turn_context", { model: "gpt-6.2-sol" }));
		shrinkAfterStat = true;
		expect(await reader.read([dir], since)).toEqual([]);
		expect(await reader.read([dir], since)).toEqual([]);
	});
});
