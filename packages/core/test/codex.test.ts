import {
	cp,
	mkdir,
	mkdtemp,
	rename,
	rm,
	symlink,
	utimes,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	CodexQuotaReader,
	codexHomeFrom,
	type LogSource,
	latestInLog,
	parseCodexQuotaLine,
	type QuotaReading,
	readCodexUsage,
	type UnavailableReason,
} from "../src/index.js";
import { nodeFiles } from "../src/node.js";

const FIXTURE_HOME = join(import.meta.dirname, "fixtures", "codex-home");
const LOG_DIR = join("sessions", "2026", "11", "30");
const T_10_00 = Date.parse("2026-11-30T10:00:00Z") / 1000;
const T_12_00 = Date.parse("2026-11-30T12:00:00Z") / 1000;
const FIVE_HOUR_RESET = 1796050800; // 2026-11-30T15:00:00Z
const WEEKLY_RESET = 1796374800; // 2026-12-04T09:00:00Z

/** A token_count line, with its line break, with optional overrides of the event and rate_limits. */
function line(
	limits: Record<string, unknown> = {},
	event: Record<string, unknown> = {},
): string {
	return `${JSON.stringify({
		timestamp: "2026-11-30T12:00:00.000Z",
		type: "event_msg",
		...event,
		payload: {
			type: "token_count",
			info: null,
			rate_limits: {
				limit_id: "codex",
				primary: {
					used_percent: 10,
					window_minutes: 300,
					resets_at: FIVE_HOUR_RESET,
				},
				secondary: {
					used_percent: 30,
					window_minutes: 10080,
					resets_at: WEEKLY_RESET,
				},
				plan_type: "plus",
				...limits,
			},
		},
	})}\n`;
}

interface MemoryLogs extends LogSource {
	/**
	 * Replaces a file's content with another file's (new identity), like a
	 * rename over it. `sameMtime` keeps the old modification time, like a copy
	 * that keeps the source's time (`cp -p`).
	 */
	replace(path: string, text: string, sameMtime?: boolean): void;
	/** Appends to a file, keeping its identity. */
	append(path: string, text: string): void;
	remove(path: string): void;
	/** Every `readLines` call: path and offset. */
	reads: { path: string; offset: number }[];
}

/** An in-memory {@link LogSource}; `mtimeMs` counts writes. */
function memoryFiles(initial: Record<string, string>): MemoryLogs {
	const files = new Map<
		string,
		{ text: string; mtimeMs: number; id: string }
	>();
	let writes = 0;
	let ids = 0;
	const write = (
		path: string,
		text: string,
		id = `f${++ids}`,
		mtimeMs = ++writes,
	) => {
		files.set(path, { text, mtimeMs, id });
	};
	for (const [path, text] of Object.entries(initial)) write(path, text);
	const get = (path: string) => {
		const file = files.get(path);
		if (file === undefined) {
			throw Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
		}
		const bytes = Buffer.from(file.text);
		return { ...file, bytes, size: bytes.length };
	};
	const reads: { path: string; offset: number }[] = [];
	return {
		reads,
		replace: (path, text, sameMtime = false) =>
			write(path, text, undefined, sameMtime ? get(path).mtimeMs : undefined),
		append(path, text) {
			const file = get(path);
			write(path, file.text + text, file.id);
		},
		remove: (path) => files.delete(path),
		async listFiles(dir) {
			return [...files.keys()].filter((path) => path.startsWith(`${dir}/`));
		},
		async readText(path) {
			return get(path).text;
		},
		async stat(path) {
			const { size, mtimeMs, id } = get(path);
			return { size, mtimeMs, id };
		},
		async readLines(path, offset, maxBytes) {
			reads.push({ path, offset });
			const { bytes, size, mtimeMs, id } = get(path);
			const chunk = bytes.subarray(offset, offset + maxBytes);
			const end = offset + chunk.lastIndexOf(0x0a) + 1;
			const text = bytes.subarray(offset, end).toString("utf8");
			return { text, end, size, mtimeMs, id };
		},
	};
}

/** One read with a new reader, like the first refresh after the server starts. */
function readQuota(
	files: LogSource,
	codexHome: string,
	now: number,
): Promise<QuotaReading | UnavailableReason> {
	return new CodexQuotaReader(files).read(codexHome, now);
}

describe("parseCodexQuotaLine", () => {
	it("extracts both windows, the plan and the timestamp", () => {
		expect(parseCodexQuotaLine(line())).toEqual({
			capturedAt: T_12_00,
			plan: "plus",
			windows: {
				fiveHour: { usedPercent: 10, resetsAt: FIVE_HOUR_RESET },
				weekly: { usedPercent: 30, resetsAt: WEEKLY_RESET },
			},
		});
	});

	it.each([
		["empty line", ""],
		[
			"invalid JSON",
			'{"type":"event_msg","payload":{"type":"token_count","rate_limits":',
		],
		["JSON array", '["token_count","rate_limits"]'],
		["other event type", line({}, { type: "response_item" })],
		["missing timestamp", line({}, { timestamp: undefined })],
		["unparseable timestamp", line({}, { timestamp: "yesterday" })],
		["numeric timestamp", line({}, { timestamp: 1796040000 })],
		["other limit id", line({ limit_id: "other-model" })],
		[
			"rate_limits null",
			line()
				.trimEnd()
				.replace(/"rate_limits":\{.*\}\}\}$/, '"rate_limits":null}}'),
		],
		[
			"no usable window",
			line({ primary: null, secondary: { used_percent: "30" } }),
		],
	])("returns null for %s", (_name, text) => {
		expect(parseCodexQuotaLine(text)).toBeNull();
	});

	it("ignores a conversation line that only mentions the keywords", () => {
		const text = JSON.stringify({
			timestamp: "2026-11-30T12:00:00Z",
			type: "response_item",
			payload: {
				type: "message",
				content: 'say "token_count" and "rate_limits"',
			},
		});
		expect(parseCodexQuotaLine(text)).toBeNull();
	});

	it("keeps the window that is present when the other is missing or malformed", () => {
		const reading = parseCodexQuotaLine(
			line({ secondary: { used_percent: null } }),
		);
		expect(reading?.windows).toEqual({
			fiveHour: { usedPercent: 10, resetsAt: FIVE_HOUR_RESET },
		});
	});

	it("accepts a window without a reset time", () => {
		const reading = parseCodexQuotaLine(
			line({ primary: { used_percent: 12, window_minutes: 300 } }),
		);
		expect(reading?.windows.fiveHour).toEqual({
			usedPercent: 12,
			resetsAt: null,
		});
	});

	it.each([1e20, -1e20])(
		"treats an impossible reset time (%s) as unknown",
		(resetsAt) => {
			const reading = parseCodexQuotaLine(
				line({
					primary: {
						used_percent: 80,
						window_minutes: 300,
						resets_at: resetsAt,
					},
				}),
			);
			expect(reading?.windows.fiveHour).toEqual({
				usedPercent: 80,
				resetsAt: null,
			});
		},
	);

	it("maps windows by window_minutes, not by position", () => {
		const reading = parseCodexQuotaLine(
			line({
				primary: {
					used_percent: 30,
					window_minutes: 10080,
					resets_at: WEEKLY_RESET,
				},
				secondary: {
					used_percent: 10,
					window_minutes: 300,
					resets_at: FIVE_HOUR_RESET,
				},
			}),
		);
		expect(reading?.windows.fiveHour?.usedPercent).toBe(10);
		expect(reading?.windows.weekly?.usedPercent).toBe(30);
	});

	it("reads a plan with only the weekly window, sent as primary", () => {
		// Shape seen with codex-cli 0.174.0 on a `prolite` plan (5 Dec 2026).
		const reading = parseCodexQuotaLine(
			line({
				primary: {
					used_percent: 4,
					window_minutes: 10080,
					resets_at: WEEKLY_RESET,
				},
				secondary: null,
			}),
		);
		expect(reading?.windows.fiveHour).toBeUndefined();
		expect(reading?.windows.weekly).toEqual({
			usedPercent: 4,
			resetsAt: WEEKLY_RESET,
		});
	});

	it("falls back to position when window_minutes is absent", () => {
		const reading = parseCodexQuotaLine(
			line({ primary: { used_percent: 7 }, secondary: { used_percent: 8 } }),
		);
		expect(reading?.windows.fiveHour?.usedPercent).toBe(7);
		expect(reading?.windows.weekly?.usedPercent).toBe(8);
	});

	it("skips a window with an unknown window_minutes", () => {
		const reading = parseCodexQuotaLine(
			line({
				primary: {
					used_percent: 7,
					window_minutes: 60,
					resets_at: FIVE_HOUR_RESET,
				},
			}),
		);
		expect(reading?.windows.fiveHour).toBeUndefined();
		expect(reading?.windows.weekly?.usedPercent).toBe(30);
	});

	it("accepts a missing or null limit_id", () => {
		expect(parseCodexQuotaLine(line({ limit_id: null }))).not.toBeNull();
		expect(parseCodexQuotaLine(line({ limit_id: undefined }))).not.toBeNull();
	});

	it("drops a plan that is not a short identifier", () => {
		expect(
			parseCodexQuotaLine(line({ plan_type: "<b>plus</b>" }))?.plan,
		).toBeNull();
		expect(parseCodexQuotaLine(line({ plan_type: 3 }))?.plan).toBeNull();
		expect(
			parseCodexQuotaLine(line({ plan_type: "x".repeat(33) }))?.plan,
		).toBeNull();
	});
});

describe("latestInLog", () => {
	it("picks the newest entry by timestamp, not by line order", () => {
		const newer = line({ primary: { used_percent: 50, window_minutes: 300 } });
		const older = line(
			{ primary: { used_percent: 5, window_minutes: 300 } },
			{ timestamp: "2026-11-30T11:00:00Z" },
		);
		expect(
			latestInLog(`${newer}\n${older}\nnot json\n`)?.windows.fiveHour
				?.usedPercent,
		).toBe(50);
	});

	it("ignores entries dated after notAfter", () => {
		const newer = line({ primary: { used_percent: 50, window_minutes: 300 } });
		const older = line(
			{ primary: { used_percent: 5, window_minutes: 300 } },
			{ timestamp: "2026-11-30T11:00:00Z" },
		);
		expect(
			latestInLog(`${newer}\n${older}`, T_12_00 - 1)?.windows.fiveHour
				?.usedPercent,
		).toBe(5);
	});

	it("returns null when no line holds quota data", () => {
		expect(latestInLog("")).toBeNull();
	});
});

describe("readLatestCodexQuota", () => {
	const NOW = T_12_00 + 60;

	it("reports no-source when there are no session logs", async () => {
		expect(await readQuota(memoryFiles({}), "/home/x/.codex", NOW)).toBe(
			"no-source",
		);
	});

	it("reports no-quota-data when logs exist but hold no quota entry", async () => {
		const files = memoryFiles({
			"/c/sessions/a.jsonl": '{"type":"session_meta"}\n',
		});
		expect(await readQuota(files, "/c", NOW)).toBe("no-quota-data");
	});

	it("skips a file that disappears after listing", async () => {
		const files = memoryFiles({ "/c/sessions/b.jsonl": line() });
		const listing = {
			...files,
			listFiles: async (dir: string) =>
				dir === "/c/sessions"
					? ["/c/sessions/a.jsonl", "/c/sessions/b.jsonl"]
					: [],
		};
		const reading = await readQuota(listing, "/c/", NOW);
		expect(reading).toMatchObject({ capturedAt: T_12_00 });
	});

	it("skips a file that can't be read, instead of failing", async () => {
		const files = memoryFiles({
			"/c/sessions/a.jsonl": line({}, { timestamp: "2026-11-30T12:00:30Z" }),
			"/c/sessions/b.jsonl": line(),
		});
		const source: LogSource = {
			...files,
			readLines: async (path, offset, max) => {
				if (path.endsWith("a.jsonl")) {
					throw Object.assign(new Error("I/O error"), { code: "EIO" });
				}
				return files.readLines(path, offset, max);
			},
		};
		expect(await readQuota(source, "/c", NOW)).toMatchObject({
			capturedAt: T_12_00,
		});
	});

	it("compares entries across files by their own timestamps", async () => {
		const files = memoryFiles({
			"/c/sessions/z-listed-last-but-older.jsonl": line(
				{ primary: { used_percent: 1, window_minutes: 300 } },
				{ timestamp: "2026-11-30T08:00:00Z" },
			),
			"/c/sessions/a-newer.jsonl": line({
				primary: { used_percent: 2, window_minutes: 300 },
			}),
		});
		const reading = await readQuota(files, "/c", NOW);
		expect(
			typeof reading === "object" && reading.windows.fiveHour?.usedPercent,
		).toBe(2);
	});

	it("reads archived sessions too, and the newest entry wins there", async () => {
		const files = memoryFiles({
			"/c/sessions/active.jsonl": line(
				{ primary: { used_percent: 1, window_minutes: 300 } },
				{ timestamp: "2026-11-30T08:00:00Z" },
			),
			"/c/archived_sessions/archived.jsonl": line({
				primary: { used_percent: 2, window_minutes: 300 },
			}),
		});
		const reading = await readQuota(files, "/c", NOW);
		expect(
			typeof reading === "object" && reading.windows.fiveHour?.usedPercent,
		).toBe(2);
	});

	it("finds data when every session is archived", async () => {
		const files = memoryFiles({ "/c/archived_sessions/a.jsonl": line() });
		expect(await readQuota(files, "/c", NOW)).toMatchObject({
			capturedAt: T_12_00,
		});
	});

	/** ISO timestamp `seconds` after NOW. Fixed offsets pin the 5-minute tolerance. */
	const ahead = (seconds: number) =>
		new Date((NOW + seconds) * 1000).toISOString();

	it("ignores an entry dated more than 300 s ahead of now", async () => {
		const files = memoryFiles({
			"/c/sessions/future.jsonl": line(
				{ primary: { used_percent: 99, window_minutes: 300 } },
				{ timestamp: ahead(301) },
			),
			"/c/sessions/real.jsonl": line({
				primary: { used_percent: 2, window_minutes: 300 },
			}),
		});
		const reading = await readQuota(files, "/c", NOW);
		expect(
			typeof reading === "object" && reading.windows.fiveHour?.usedPercent,
		).toBe(2);
	});

	it("accepts an entry exactly 300 s ahead of now", async () => {
		const files = memoryFiles({
			"/c/sessions/a.jsonl": line({}, { timestamp: ahead(300) }),
		});
		expect(await readQuota(files, "/c", NOW)).toMatchObject({
			capturedAt: NOW + 300,
		});
	});

	it("reports no-quota-data when every entry is past the cutoff", async () => {
		const files = memoryFiles({
			"/c/sessions/a.jsonl": line({}, { timestamp: ahead(301) }),
			"/c/archived_sessions/b.jsonl": line({}, { timestamp: ahead(3_600) }),
		});
		expect(await readQuota(files, "/c", NOW)).toBe("no-quota-data");
	});

	it("reads each path once even if a source lists it twice", async () => {
		const files = memoryFiles({ "/c/sessions/a.jsonl": line() });
		const source: LogSource = {
			...files,
			listFiles: async () => ["/c/sessions/a.jsonl"],
		};
		await readQuota(source, "/c", NOW);
		expect(files.reads.map((r) => r.path)).toEqual(["/c/sessions/a.jsonl"]);
	});

	it("leaves a last line without a line break for the next call", async () => {
		const files = memoryFiles({
			"/c/sessions/a.jsonl": line().trimEnd(),
		});
		expect(await readQuota(files, "/c", NOW)).toBe("no-quota-data");
	});
});

describe("CodexQuotaReader between calls", () => {
	const NOW = T_12_00 + 60;
	const A = "/c/sessions/a.jsonl";
	const B = "/c/sessions/b.jsonl";
	/** A line at `seconds` after 12:00 with this 5-hour percentage. */
	const at = (seconds: number, used = 10) =>
		line(
			{ primary: { used_percent: used, window_minutes: 300 } },
			{ timestamp: new Date((T_12_00 + seconds) * 1000).toISOString() },
		);
	const fiveHour = (reading: QuotaReading | UnavailableReason) =>
		typeof reading === "object" ? reading.windows.fiveHour?.usedPercent : null;

	it("doesn't read an unchanged log again", async () => {
		const files = memoryFiles({ [A]: at(0, 1), [B]: at(-60, 2) });
		const reader = new CodexQuotaReader(files);
		expect(fiveHour(await reader.read("/c", NOW))).toBe(1);
		files.reads.length = 0;
		expect(fiveHour(await reader.read("/c", NOW + 30))).toBe(1);
		expect(files.reads).toEqual([]);
	});

	it("reads a grown log only from where it stopped", async () => {
		const files = memoryFiles({ [A]: at(-60, 1), [B]: at(0, 2) });
		const reader = new CodexQuotaReader(files);
		expect(fiveHour(await reader.read("/c", NOW))).toBe(2);
		const sizeBefore = (await files.stat(A)).size;
		files.append(A, at(30, 3));
		files.reads.length = 0;
		expect(fiveHour(await reader.read("/c", NOW))).toBe(3);
		expect(files.reads).toEqual([{ path: A, offset: sizeBefore }]);
	});

	it("keeps a log's newest reading when new lines are older", async () => {
		const files = memoryFiles({ [A]: at(0, 1) });
		const reader = new CodexQuotaReader(files);
		await reader.read("/c", NOW);
		files.append(A, at(-30, 2));
		expect(fiveHour(await reader.read("/c", NOW))).toBe(1);
	});

	it("forgets a replaced log's readings", async () => {
		const files = memoryFiles({ [A]: at(0, 1), [B]: at(-60, 2) });
		const reader = new CodexQuotaReader(files);
		expect(fiveHour(await reader.read("/c", NOW))).toBe(1);
		// Same size and modification time, another file: only its identity differs.
		files.replace(A, at(-90, 3), true);
		expect(fiveHour(await reader.read("/c", NOW))).toBe(2);
	});

	it("doesn't let a caller change the kept reading", async () => {
		const files = memoryFiles({ [A]: at(0, 1) });
		const reader = new CodexQuotaReader(files);
		const first = await reader.read("/c", NOW);
		if (typeof first !== "object" || first.windows.fiveHour === undefined) {
			throw new Error("expected a reading");
		}
		first.windows.fiveHour.usedPercent = 99;
		expect(fiveHour(await reader.read("/c", NOW))).toBe(1);
	});

	it("keeps the first of two readings with the same time in one log", async () => {
		const files = memoryFiles({ [A]: at(0, 1) + at(0, 2) });
		expect(fiveHour(await new CodexQuotaReader(files).read("/c", NOW))).toBe(1);
	});

	it("keeps the first path's reading when two logs have the same time", async () => {
		const files = memoryFiles({ [B]: at(0, 2), [A]: at(0, 1) });
		expect(fiveHour(await new CodexQuotaReader(files).read("/c", NOW))).toBe(1);
	});

	it("forgets a deleted log's readings", async () => {
		const files = memoryFiles({ [A]: at(0, 1), [B]: at(-60, 2) });
		const reader = new CodexQuotaReader(files);
		expect(fiveHour(await reader.read("/c", NOW))).toBe(1);
		files.remove(A);
		expect(fiveHour(await reader.read("/c", NOW))).toBe(2);
	});

	it("counts a reading left out as too new once the time reaches it", async () => {
		// 400 s after 12:00 is past the cutoff at NOW (12:01 + 300 s), not at NOW + 200.
		const files = memoryFiles({ [A]: at(0, 1) + at(400, 2) });
		const reader = new CodexQuotaReader(files);
		expect(fiveHour(await reader.read("/c", NOW))).toBe(1);
		expect(fiveHour(await reader.read("/c", NOW + 200))).toBe(2);
	});

	it("drops a kept reading that is too new after the clock goes back", async () => {
		const files = memoryFiles({ [A]: at(-3_600, 1) + at(0, 2) });
		const reader = new CodexQuotaReader(files);
		expect(fiveHour(await reader.read("/c", NOW))).toBe(2);
		expect(fiveHour(await reader.read("/c", T_12_00 - 1_800))).toBe(1);
	});

	it("reports no-source once every log is gone", async () => {
		const files = memoryFiles({ [A]: at(0) });
		const reader = new CodexQuotaReader(files);
		await reader.read("/c", NOW);
		files.remove(A);
		expect(await reader.read("/c", NOW)).toBe("no-source");
	});
});

describe("Codex usage from synthetic session logs on disk", () => {
	let home: string;

	beforeEach(async () => {
		home = await mkdtemp(join(tmpdir(), "aum-codex-"));
		await cp(FIXTURE_HOME, home, { recursive: true });
	});

	afterEach(async () => {
		await rm(home, { recursive: true, force: true });
	});

	it("an older log with a later modification time does not win", async () => {
		const older = join(home, LOG_DIR, "rollout-a-older.jsonl");
		const newer = join(home, LOG_DIR, "rollout-b-newer.jsonl");
		await utimes(
			newer,
			new Date("2026-11-30T12:00:01Z"),
			new Date("2026-11-30T12:00:01Z"),
		);
		await utimes(
			older,
			new Date("2026-11-30T20:00:00Z"),
			new Date("2026-11-30T20:00:00Z"),
		);

		const usage = await readCodexUsage(
			new CodexQuotaReader(nodeFiles),
			home,
			T_12_00 + 60,
		);

		expect(usage).toEqual({
			tool: "codex",
			state: "ok",
			capturedAt: T_12_00,
			ageSeconds: 60,
			plan: "plus",
			windows: {
				fiveHour: {
					kind: "fiveHour",
					state: "ok",
					usedPercent: 35,
					leftPercent: 65,
					resetsAt: FIVE_HOUR_RESET,
				},
				weekly: {
					kind: "weekly",
					state: "ok",
					usedPercent: 45.5,
					leftPercent: 54.5,
					resetsAt: WEEKLY_RESET,
				},
			},
		});
	});

	it("an active entry beats an older archived log modified later", async () => {
		const archived = join(home, "archived_sessions", "2026", "11", "30");
		await mkdir(archived, { recursive: true });
		const archivedLog = join(archived, "rollout-a-older.jsonl");
		await rename(join(home, LOG_DIR, "rollout-a-older.jsonl"), archivedLog);
		await utimes(
			archivedLog,
			new Date("2026-11-30T20:00:00Z"),
			new Date("2026-11-30T20:00:00Z"),
		);

		const usage = await readCodexUsage(
			new CodexQuotaReader(nodeFiles),
			home,
			T_12_00 + 60,
		);
		expect(usage).toMatchObject({ capturedAt: T_12_00 });
	});

	it("does not follow a symlinked archived_sessions folder", async () => {
		const outside = await mkdtemp(join(tmpdir(), "aum-outside-"));
		try {
			const log = line(
				{ primary: { used_percent: 99, window_minutes: 300 } },
				{ timestamp: "2026-11-30T12:30:00Z" },
			);
			await writeFile(join(outside, "x.jsonl"), log);
			await symlink(outside, join(home, "archived_sessions"));
			const usage = await readCodexUsage(
				new CodexQuotaReader(nodeFiles),
				home,
				T_12_00 + 3_600,
			);
			expect(usage).toMatchObject({ capturedAt: T_12_00 });
		} finally {
			await rm(outside, { recursive: true, force: true });
		}
	});

	it("never carries conversation text into the result", async () => {
		const usage = await readCodexUsage(
			new CodexQuotaReader(nodeFiles),
			home,
			T_12_00,
		);
		expect(JSON.stringify(usage)).not.toMatch(/SYNTHETIC-|synthetic/);
	});

	it("does not follow symbolic links", async () => {
		const outside = await mkdtemp(join(tmpdir(), "aum-outside-"));
		try {
			await cp(
				join(FIXTURE_HOME, LOG_DIR, "rollout-a-older.jsonl"),
				join(outside, "x.jsonl"),
			);
			await rm(join(home, "sessions"), { recursive: true });
			await cp(FIXTURE_HOME, home, {
				recursive: true,
				filter: (src) => !src.endsWith(".jsonl"),
			});
			await symlink(
				join(outside, "x.jsonl"),
				join(home, LOG_DIR, "link.jsonl"),
			);
			expect(await readQuota(nodeFiles, home, T_12_00)).toBe("no-source");
		} finally {
			await rm(outside, { recursive: true, force: true });
		}
	});

	it("reports no-source when the Codex folder does not exist", async () => {
		const usage = await readCodexUsage(
			new CodexQuotaReader(nodeFiles),
			join(home, "missing"),
			T_12_00,
		);
		expect(usage).toEqual({
			tool: "codex",
			state: "unavailable",
			reason: "no-source",
		});
	});

	it("uses the older entry's numbers only if nothing newer exists", async () => {
		await rm(join(home, LOG_DIR, "rollout-b-newer.jsonl"));
		const usage = await readCodexUsage(
			new CodexQuotaReader(nodeFiles),
			home,
			T_10_00,
		);
		expect(usage.state === "ok" && usage.windows.fiveHour.usedPercent).toBe(20);
	});
});

describe("codexHomeFrom", () => {
	it("prefers $CODEX_HOME", () => {
		expect(codexHomeFrom({ CODEX_HOME: "/opt/codex" }, "/Users/x")).toBe(
			"/opt/codex",
		);
	});

	it("falls back to ~/.codex when unset or empty", () => {
		expect(codexHomeFrom({}, "/Users/x")).toBe("/Users/x/.codex");
		expect(codexHomeFrom({ CODEX_HOME: "" }, "/Users/x/")).toBe(
			"/Users/x/.codex",
		);
	});
});
