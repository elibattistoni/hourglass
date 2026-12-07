import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	type FileSource,
	mergeClaudeReadings,
	parseClaudeSnapshot,
	type QuotaReading,
	quotaFromStatusLine,
	readClaudeQuota,
	readClaudeUsage,
	serializeClaudeSnapshot,
	snapshotDirFrom,
	toToolUsage,
	withoutFutureDates,
} from "../src/index.js";
import { nodeFiles } from "../src/node.js";

const T_12_00 = Date.parse("2026-11-30T12:00:00Z") / 1000;
const FIVE_HOUR_RESET = 1796050800; // 2026-11-30T15:00:00Z
const WEEKLY_RESET = 1796374800; // 2026-12-04T09:00:00Z
const DIR = "/home/u/.cache/ai-usage-monitor";
const SNAPSHOT = `${DIR}/claude-rate-limits.json`;

/** A status-line payload shaped like the documented one, with extra fields. */
function payload(rateLimits: unknown): Record<string, unknown> {
	return {
		session_id: "secret-session-id",
		transcript_path: "/home/u/.claude/projects/p/s.jsonl",
		cwd: "/home/u/private-project",
		model: { id: "claude-opus-5-5", display_name: "Opus" },
		rate_limits: rateLimits,
	};
}

const BOTH = {
	five_hour: { used_percentage: 23.5, resets_at: FIVE_HOUR_RESET },
	seven_day: { used_percentage: 41.2, resets_at: WEEKLY_RESET },
};

function reading(
	windows: QuotaReading["windows"],
	capturedAt = T_12_00,
): QuotaReading {
	return { capturedAt, plan: null, windows };
}

function memoryFiles(files: Record<string, string>): FileSource {
	return {
		async listFiles(dir) {
			return Object.keys(files).filter((path) => path.startsWith(`${dir}/`));
		},
		async readText(path) {
			const text = files[path];
			if (text === undefined) throw new Error(`ENOENT: ${path}`);
			return text;
		},
	};
}

describe("quotaFromStatusLine", () => {
	it("extracts both windows, unrounded, with the capture time", () => {
		expect(quotaFromStatusLine(payload(BOTH), T_12_00)).toEqual({
			capturedAt: T_12_00,
			plan: null,
			windows: {
				fiveHour: { usedPercent: 23.5, resetsAt: FIVE_HOUR_RESET },
				weekly: { usedPercent: 41.2, resetsAt: WEEKLY_RESET },
			},
		});
	});

	it("dates every window with the session's last reply, if given", () => {
		const asOf = T_12_00 - 30;
		expect(quotaFromStatusLine(payload(BOTH), T_12_00, asOf)?.windows).toEqual({
			fiveHour: { usedPercent: 23.5, resetsAt: FIVE_HOUR_RESET, asOf },
			weekly: { usedPercent: 41.2, resetsAt: WEEKLY_RESET, asOf },
		});
	});

	it("ignores an as_of in the payload itself", () => {
		const limits = {
			seven_day: { ...BOTH.seven_day, as_of: T_12_00 + 999 },
		};
		expect(
			quotaFromStatusLine(payload(limits), T_12_00)?.windows.weekly,
		).toEqual({ usedPercent: 41.2, resetsAt: WEEKLY_RESET });
	});

	it("keeps the window that is present when the other is absent", () => {
		expect(
			quotaFromStatusLine(payload({ seven_day: BOTH.seven_day }), T_12_00)
				?.windows,
		).toEqual({ weekly: { usedPercent: 41.2, resetsAt: WEEKLY_RESET } });
	});

	it("skips a malformed window and keeps the other", () => {
		const limits = {
			five_hour: { used_percentage: "23.5", resets_at: FIVE_HOUR_RESET },
			seven_day: BOTH.seven_day,
		};
		expect(quotaFromStatusLine(payload(limits), T_12_00)?.windows).toEqual({
			weekly: { usedPercent: 41.2, resetsAt: WEEKLY_RESET },
		});
	});

	it("accepts a window without a usable reset time", () => {
		const limits = { five_hour: { used_percentage: 5, resets_at: "soon" } };
		expect(quotaFromStatusLine(payload(limits), T_12_00)?.windows).toEqual({
			fiveHour: { usedPercent: 5, resetsAt: null },
		});
	});

	it.each([1e20, -1e20])(
		"treats an impossible reset time (%s) as unknown",
		(resetsAt) => {
			const limits = {
				five_hour: { used_percentage: 80, resets_at: resetsAt },
			};
			expect(quotaFromStatusLine(payload(limits), T_12_00)?.windows).toEqual({
				fiveHour: { usedPercent: 80, resetsAt: null },
			});
		},
	);

	it("keeps 80% used, not a reset, for an impossible past reset time", () => {
		const limits = { five_hour: { used_percentage: 80, resets_at: -1e20 } };
		const quota = quotaFromStatusLine(payload(limits), T_12_00);
		expect(quota).not.toBeNull();
		const usage = toToolUsage("claude", quota ?? "no-quota-data", T_12_00);
		expect(usage.state !== "unavailable" && usage.windows.fiveHour).toEqual({
			kind: "fiveHour",
			state: "ok",
			usedPercent: 80,
			leftPercent: 20,
			resetsAt: null,
		});
	});

	it("ignores the spend limit and any other key", () => {
		const limits = {
			...BOTH,
			spend_limit: {
				used_percentage: 62.8,
				resets_at: 1740787200,
				used_usd: 314.12,
				limit_usd: 500,
				period: "monthly",
			},
		};
		expect(
			Object.keys(quotaFromStatusLine(payload(limits), T_12_00)?.windows ?? {}),
		).toEqual(["fiveHour", "weekly"]);
	});

	it.each([
		["rate_limits absent", { model: { display_name: "Opus" } }],
		["rate_limits null", payload(null)],
		["rate_limits an array", payload([BOTH.five_hour])],
		["no known window", payload({ spend_limit: { used_percentage: 1 } })],
		["windows null", payload({ five_hour: null, seven_day: null })],
		["payload not an object", "rate_limits"],
		["payload null", null],
	])("returns null when %s", (_, input) => {
		expect(quotaFromStatusLine(input, T_12_00)).toBeNull();
	});
});

describe("mergeClaudeReadings", () => {
	const weekly41 = { weekly: { usedPercent: 41, resetsAt: WEEKLY_RESET } };

	it("keeps a saved window Claude Code dropped after its reset", () => {
		const previous = reading({
			fiveHour: { usedPercent: 80, resetsAt: T_12_00 - 60 },
		});
		expect(mergeClaudeReadings(reading(weekly41), previous).windows).toEqual({
			fiveHour: { usedPercent: 80, resetsAt: T_12_00 - 60 },
			weekly: { usedPercent: 41, resetsAt: WEEKLY_RESET },
		});
	});

	it("keeps a saved window that has not reset when the payload lacks it", () => {
		// An idle session whose own 5-hour window expired doesn't report the
		// active session's current one.
		const previous = reading({
			fiveHour: { usedPercent: 80, resetsAt: T_12_00 + 1 },
		});
		expect(
			mergeClaudeReadings(reading(weekly41), previous).windows.fiveHour,
		).toEqual({ usedPercent: 80, resetsAt: T_12_00 + 1 });
	});

	it("drops a saved window without a reset time when the payload lacks it", () => {
		const previous = reading({ fiveHour: { usedPercent: 80, resetsAt: null } });
		expect(
			mergeClaudeReadings(reading(weekly41), previous).windows.fiveHour,
		).toBeUndefined();
	});

	it("keeps the higher usage within the same window", () => {
		// Idle session (30%) after an active one saved 41% of the same week.
		const previous = reading(weekly41);
		const next = reading({
			weekly: { usedPercent: 30, resetsAt: WEEKLY_RESET },
		});
		expect(mergeClaudeReadings(next, previous).windows.weekly).toEqual({
			usedPercent: 41,
			resetsAt: WEEKLY_RESET,
		});
	});

	it("takes the payload's higher usage within the same window", () => {
		const next = reading({
			weekly: { usedPercent: 45, resetsAt: WEEKLY_RESET },
		});
		expect(mergeClaudeReadings(next, reading(weekly41)).windows.weekly).toEqual(
			{ usedPercent: 45, resetsAt: WEEKLY_RESET },
		);
	});

	it("takes a new window even with lower usage", () => {
		const next = reading({
			weekly: { usedPercent: 2, resetsAt: WEEKLY_RESET + 604800 },
		});
		expect(mergeClaudeReadings(next, reading(weekly41)).windows.weekly).toEqual(
			{ usedPercent: 2, resetsAt: WEEKLY_RESET + 604800 },
		);
	});

	it("keeps the saved window over an older one from the payload", () => {
		const next = reading({
			weekly: { usedPercent: 90, resetsAt: WEEKLY_RESET - 1 },
		});
		expect(mergeClaudeReadings(next, reading(weekly41)).windows.weekly).toEqual(
			{ usedPercent: 41, resetsAt: WEEKLY_RESET },
		);
	});

	describe("dated readings (when each session last got a reply)", () => {
		const at = (usedPercent: number, asOf: number) => ({
			weekly: { usedPercent, resetsAt: WEEKLY_RESET, asOf },
		});

		it("takes a fresher reading with lower usage: a free reset on claude.ai", () => {
			const next = reading(at(0, T_12_00 + 60));
			expect(
				mergeClaudeReadings(next, reading(at(100, T_12_00))).windows.weekly,
			).toEqual({ usedPercent: 0, resetsAt: WEEKLY_RESET, asOf: T_12_00 + 60 });
		});

		it("keeps a fresher saved reading over an idle session's older, higher one", () => {
			// After the reset, an idle session replays 100% from before it.
			const idle = reading(at(100, T_12_00 - 3600), T_12_00 + 120);
			const saved = reading(at(5, T_12_00 + 60), T_12_00 + 60);
			expect(mergeClaudeReadings(idle, saved)).toEqual(saved);
		});

		it("keeps the higher usage when both are dated the same second", () => {
			const next = reading(at(40, T_12_00));
			expect(
				mergeClaudeReadings(next, reading(at(41, T_12_00))).windows.weekly
					?.usedPercent,
			).toBe(41);
		});

		it("takes a dated reading over an undated saved one (an older snapshot)", () => {
			const next = reading(at(0, T_12_00));
			const undated = reading({
				weekly: { usedPercent: 100, resetsAt: WEEKLY_RESET },
			});
			expect(mergeClaudeReadings(next, undated).windows.weekly).toEqual(
				next.windows.weekly,
			);
		});

		it("falls back to the higher usage for an undated reading", () => {
			const undated = reading({
				weekly: { usedPercent: 30, resetsAt: WEEKLY_RESET },
			});
			expect(
				mergeClaudeReadings(undated, reading(at(41, T_12_00))).windows.weekly,
			).toEqual({ usedPercent: 41, resetsAt: WEEKLY_RESET, asOf: T_12_00 });
		});

		it("keeps a dated saved reading over an undated one, even with higher usage", () => {
			const saved = reading(at(50, T_12_00));
			for (const used of [60, 50, 40]) {
				const undated = reading(
					{ weekly: { usedPercent: used, resetsAt: WEEKLY_RESET } },
					T_12_00 + 60,
				);
				expect(mergeClaudeReadings(undated, saved)).toEqual(saved);
			}
		});

		it("an undated replay from before a reset can't bring back 100% (Codex review, PR #30)", () => {
			// A saves the post-reset 0%; idle B, whose transcript can't be read,
			// replays 100%; A's own 0% replay must still hold.
			let snapshot = reading(at(0, T_12_00));
			const undatedReplay = reading({
				weekly: { usedPercent: 100, resetsAt: WEEKLY_RESET },
			});
			snapshot = mergeClaudeReadings(undatedReplay, snapshot);
			expect(snapshot.windows.weekly?.usedPercent).toBe(0);
			snapshot = parseClaudeSnapshot(
				serializeClaudeSnapshot(
					mergeClaudeReadings(reading(at(0, T_12_00)), snapshot),
				),
			) as QuotaReading;
			expect(snapshot.windows.weekly).toEqual(at(0, T_12_00).weekly);
			const later = mergeClaudeReadings(reading(at(2, T_12_00 + 60)), snapshot);
			expect(later.windows.weekly).toEqual(at(2, T_12_00 + 60).weekly);
		});

		it("a replay of the same reply keeps the saved capture time (Codex review, PR #30)", () => {
			const saved = reading(at(41, T_12_00), T_12_00);
			const replay = reading(at(41, T_12_00), T_12_00 + 7200);
			expect(mergeClaudeReadings(replay, saved)).toEqual(saved);
		});

		it("a new reply with the same usage advances the capture time", () => {
			const saved = reading(at(41, T_12_00), T_12_00);
			const next = reading(at(41, T_12_00 + 60), T_12_00 + 60);
			expect(mergeClaudeReadings(next, saved)).toEqual(next);
		});

		it("still lets a new window win over a fresher reading of the old one", () => {
			const newWeek = {
				weekly: {
					usedPercent: 1,
					resetsAt: WEEKLY_RESET + 604800,
					asOf: T_12_00,
				},
			};
			expect(
				mergeClaudeReadings(reading(newWeek), reading(at(90, T_12_00 + 60)))
					.windows.weekly,
			).toEqual(newWeek.weekly);
		});
	});

	it("takes the payload's window when either reset time is unknown", () => {
		const unknownNext = reading({ weekly: { usedPercent: 5, resetsAt: null } });
		expect(
			mergeClaudeReadings(unknownNext, reading(weekly41)).windows.weekly,
		).toEqual({ usedPercent: 5, resetsAt: null });
		const unknownPrevious = reading({
			weekly: { usedPercent: 90, resetsAt: null },
		});
		expect(
			mergeClaudeReadings(reading(weekly41), unknownPrevious).windows.weekly,
		).toEqual({ usedPercent: 41, resetsAt: WEEKLY_RESET });
	});

	describe("capture time", () => {
		const saved = reading(weekly41, T_12_00);
		const later = T_12_00 + 7200;

		it("keeps the saved time when every window comes from the snapshot", () => {
			// Idle session: lower usage of the same week, no 5-hour window.
			const idle = reading(
				{ weekly: { usedPercent: 30, resetsAt: WEEKLY_RESET } },
				later,
			);
			expect(mergeClaudeReadings(idle, saved)).toEqual({
				capturedAt: T_12_00,
				plan: null,
				windows: weekly41,
			});
		});

		it("keeps the saved time for a payload with only an older window", () => {
			const older = reading(
				{ weekly: { usedPercent: 90, resetsAt: WEEKLY_RESET - 1 } },
				later,
			);
			expect(mergeClaudeReadings(older, saved).capturedAt).toBe(T_12_00);
		});

		it("takes the payload's time when it repeats the same numbers", () => {
			expect(
				mergeClaudeReadings(reading(weekly41, later), saved).capturedAt,
			).toBe(later);
		});

		it("takes the payload's time when one window advances", () => {
			const next = reading(
				{ fiveHour: { usedPercent: 3, resetsAt: T_12_00 + 18000 } },
				later,
			);
			expect(mergeClaudeReadings(next, saved)).toEqual({
				capturedAt: later,
				plan: null,
				windows: {
					fiveHour: { usedPercent: 3, resetsAt: T_12_00 + 18000 },
					...weekly41,
				},
			});
		});

		it("takes the payload's time for higher usage or a new window", () => {
			const higher = reading(
				{ weekly: { usedPercent: 42, resetsAt: WEEKLY_RESET } },
				later,
			);
			expect(mergeClaudeReadings(higher, saved).capturedAt).toBe(later);
			const newWeek = reading(
				{ weekly: { usedPercent: 1, resetsAt: WEEKLY_RESET + 604800 } },
				later,
			);
			expect(mergeClaudeReadings(newWeek, saved).capturedAt).toBe(later);
		});
	});

	it("returns the payload's reading unchanged without a saved one", () => {
		expect(mergeClaudeReadings(reading(weekly41), null)).toEqual(
			reading(weekly41),
		);
	});
});

describe("withoutFutureDates", () => {
	const dated = (asOf: number) =>
		reading({
			fiveHour: { usedPercent: 10, resetsAt: FIVE_HOUR_RESET, asOf: T_12_00 },
			weekly: { usedPercent: 41, resetsAt: WEEKLY_RESET, asOf },
		});

	it("keeps dates up to 5 seconds after now", () => {
		expect(withoutFutureDates(dated(T_12_00 + 5), T_12_00)).toEqual(
			dated(T_12_00 + 5),
		);
	});

	it("drops a date further ahead, leaving the window undated (Codex review, PR #30)", () => {
		expect(withoutFutureDates(dated(T_12_00 + 120), T_12_00)).toEqual(
			reading({
				fiveHour: { usedPercent: 10, resetsAt: FIVE_HOUR_RESET, asOf: T_12_00 },
				weekly: { usedPercent: 41, resetsAt: WEEKLY_RESET },
			}),
		);
	});

	it("lets a dated reply win after the clock was set back", () => {
		const saved = withoutFutureDates(dated(T_12_00 + 120), T_12_00);
		const reply = reading({
			weekly: { usedPercent: 0, resetsAt: WEEKLY_RESET, asOf: T_12_00 },
		});
		expect(mergeClaudeReadings(reply, saved).windows.weekly?.usedPercent).toBe(
			0,
		);
	});
});

describe("snapshot file format", () => {
	it("writes numbers only, in the spike's format", () => {
		const limits = {
			...BOTH,
			spend_limit: { used_percentage: 62.8, used_usd: 314.12 },
		};
		const quota = quotaFromStatusLine(payload(limits), T_12_00);
		expect(quota).not.toBeNull();
		expect(serializeClaudeSnapshot(quota as QuotaReading)).toBe(
			`{"captured_at":${T_12_00},"rate_limits":{"five_hour":{"used_percentage":23.5,"resets_at":${FIVE_HOUR_RESET}},"seven_day":{"used_percentage":41.2,"resets_at":${WEEKLY_RESET}}}}\n`,
		);
	});

	it("writes a missing reset time as null and leaves out a missing window", () => {
		expect(
			serializeClaudeSnapshot(
				reading({ weekly: { usedPercent: 7, resetsAt: null } }),
			),
		).toBe(
			`{"captured_at":${T_12_00},"rate_limits":{"seven_day":{"used_percentage":7,"resets_at":null}}}\n`,
		);
	});

	it("reads back what it writes", () => {
		const quota = reading({
			fiveHour: { usedPercent: 23.5, resetsAt: FIVE_HOUR_RESET },
			weekly: { usedPercent: 41.2, resetsAt: null },
		});
		expect(parseClaudeSnapshot(serializeClaudeSnapshot(quota))).toEqual(quota);
	});

	it("writes and reads back when each window's numbers were current", () => {
		const quota = reading({
			fiveHour: { usedPercent: 23.5, resetsAt: FIVE_HOUR_RESET },
			weekly: { usedPercent: 41.2, resetsAt: WEEKLY_RESET, asOf: T_12_00 },
		});
		const text = serializeClaudeSnapshot(quota);
		expect(text).toContain(
			`"seven_day":{"used_percentage":41.2,"resets_at":${WEEKLY_RESET},"as_of":${T_12_00}}`,
		);
		expect(parseClaudeSnapshot(text)).toEqual(quota);
	});

	it.each([
		["a string", `"${T_12_00}"`],
		["far in the future", "1e20"],
		["null", "null"],
	])("ignores an as_of that is %s", (_, asOf) => {
		const text = `{"captured_at":${T_12_00},"rate_limits":{"seven_day":{"used_percentage":7,"resets_at":${WEEKLY_RESET},"as_of":${asOf}}}}`;
		expect(parseClaudeSnapshot(text)?.windows.weekly).toEqual({
			usedPercent: 7,
			resetsAt: WEEKLY_RESET,
		});
	});

	it("reads a snapshot written by the Python spike", () => {
		const spike = `{"captured_at": 1796073645, "rate_limits": {"five_hour": {"used_percentage": 25, "resets_at": 1796077200}, "seven_day": {"used_percentage": 10, "resets_at": 1796223600}}}`;
		expect(parseClaudeSnapshot(spike)).toEqual({
			capturedAt: 1796073645,
			plan: null,
			windows: {
				fiveHour: { usedPercent: 25, resetsAt: 1796077200 },
				weekly: { usedPercent: 10, resetsAt: 1796223600 },
			},
		});
	});

	it.each([
		["not JSON", "{"],
		["empty", ""],
		["no capture time", `{"rate_limits":${JSON.stringify(BOTH)}}`],
		[
			"a capture time that is a string",
			`{"captured_at":"${T_12_00}","rate_limits":${JSON.stringify(BOTH)}}`,
		],
		// A Date can't hold these; the UI refuses them, and refusing the whole
		// message would hide Codex too (Codex review, PR #8).
		[
			"a capture time far in the past",
			`{"captured_at":-1e20,"rate_limits":${JSON.stringify(BOTH)}}`,
		],
		[
			"a capture time far in the future",
			`{"captured_at":1e20,"rate_limits":${JSON.stringify(BOTH)}}`,
		],
		["no windows", `{"captured_at":${T_12_00},"rate_limits":{}}`],
		["rate_limits missing", `{"captured_at":${T_12_00}}`],
		["a JSON array", "[]"],
	])("rejects a snapshot with %s", (_, text) => {
		expect(parseClaudeSnapshot(text)).toBeNull();
	});
});

describe("readClaudeQuota", () => {
	const snapshot = serializeClaudeSnapshot(
		reading({
			fiveHour: { usedPercent: 23.5, resetsAt: FIVE_HOUR_RESET },
			weekly: { usedPercent: 41.2, resetsAt: WEEKLY_RESET },
		}),
	);

	it("snapshotDirFrom puts the folder under ~/.cache", () => {
		expect(snapshotDirFrom("/home/u/")).toBe(DIR);
	});

	it("reports no-source when there is no snapshot", async () => {
		expect(await readClaudeQuota(memoryFiles({}), DIR, T_12_00)).toBe(
			"no-source",
		);
	});

	it("ignores other files in the folder, such as a half-written temp file", async () => {
		const files = memoryFiles({ [`${DIR}/.claude-rate-limits.tmp`]: snapshot });
		expect(await readClaudeQuota(files, DIR, T_12_00)).toBe("no-source");
	});

	it("reports no-source when the snapshot disappears before it is read", async () => {
		const files: FileSource = {
			async listFiles() {
				return [SNAPSHOT];
			},
			async readText() {
				throw new Error("ENOENT");
			},
		};
		expect(await readClaudeQuota(files, DIR, T_12_00)).toBe("no-source");
	});

	it("reports no-quota-data for an unusable snapshot", async () => {
		const files = memoryFiles({ [SNAPSHOT]: "not json" });
		expect(await readClaudeQuota(files, DIR, T_12_00)).toBe("no-quota-data");
	});

	it("accepts a snapshot dated 300 s ahead of now", async () => {
		const files = memoryFiles({ [SNAPSHOT]: snapshot });
		expect(await readClaudeQuota(files, DIR, T_12_00 - 300)).toMatchObject({
			capturedAt: T_12_00,
		});
	});

	it("rejects a snapshot dated more than 300 s ahead of now", async () => {
		const files = memoryFiles({ [SNAPSHOT]: snapshot });
		expect(await readClaudeQuota(files, DIR, T_12_00 - 301)).toBe(
			"no-quota-data",
		);
	});

	it("accepts a trailing slash on the folder", async () => {
		const files = memoryFiles({ [SNAPSHOT]: snapshot });
		expect(await readClaudeQuota(files, `${DIR}/`, T_12_00)).toMatchObject({
			capturedAt: T_12_00,
		});
	});
});

describe("readClaudeUsage", () => {
	it("normalizes the snapshot: a passed reset shows as reset, a missing window as unavailable", async () => {
		const files = memoryFiles({
			[SNAPSHOT]: serializeClaudeSnapshot(
				reading({ fiveHour: { usedPercent: 90, resetsAt: T_12_00 + 60 } }),
			),
		});
		const usage = await readClaudeUsage(files, DIR, T_12_00 + 120);
		expect(usage).toEqual({
			tool: "claude",
			state: "ok",
			capturedAt: T_12_00,
			ageSeconds: 120,
			plan: null,
			windows: {
				fiveHour: {
					kind: "fiveHour",
					state: "reset",
					usedPercent: 0,
					leftPercent: 100,
					resetsAt: T_12_00 + 60,
				},
				weekly: {
					kind: "weekly",
					state: "unavailable",
					usedPercent: null,
					leftPercent: null,
					resetsAt: null,
				},
			},
		});
	});

	it("is stale after the threshold and unavailable without a snapshot", async () => {
		const files = memoryFiles({
			[SNAPSHOT]: serializeClaudeSnapshot(
				reading({ weekly: { usedPercent: 10, resetsAt: WEEKLY_RESET } }),
			),
		});
		expect(
			(
				await readClaudeUsage(files, DIR, T_12_00 + 61, {
					staleAfterSeconds: 60,
				})
			).state,
		).toBe("stale");
		expect(await readClaudeUsage(memoryFiles({}), DIR, T_12_00)).toEqual({
			tool: "claude",
			state: "unavailable",
			reason: "no-source",
		});
	});
});

describe("Claude snapshot on disk", () => {
	let root: string;
	beforeEach(async () => {
		root = await mkdtemp(join(tmpdir(), "aum-claude-"));
	});
	afterEach(async () => {
		await rm(root, { recursive: true, force: true });
	});

	it("reads a real snapshot file", async () => {
		const dir = join(root, "cache");
		await mkdir(dir);
		await writeFile(
			join(dir, "claude-rate-limits.json"),
			`{"captured_at":${T_12_00},"rate_limits":${JSON.stringify(BOTH)}}`,
		);
		expect(await readClaudeQuota(nodeFiles, dir, T_12_00)).toMatchObject({
			windows: {
				fiveHour: { usedPercent: 23.5 },
				weekly: { usedPercent: 41.2 },
			},
		});
	});

	it("does not follow a symbolic link in place of the snapshot", async () => {
		const dir = join(root, "cache");
		await mkdir(dir);
		const elsewhere = join(root, "elsewhere.json");
		await writeFile(
			elsewhere,
			`{"captured_at":${T_12_00},"rate_limits":${JSON.stringify(BOTH)}}`,
		);
		await symlink(elsewhere, join(dir, "claude-rate-limits.json"));
		expect(await readClaudeQuota(nodeFiles, dir, T_12_00)).toBe("no-source");
	});

	it("does not follow a symbolic link swapped in after the listing", async () => {
		const dir = join(root, "cache");
		await mkdir(dir);
		const snapshot = join(dir, "claude-rate-limits.json");
		const elsewhere = join(root, "elsewhere.json");
		const content = `{"captured_at":${T_12_00},"rate_limits":${JSON.stringify(BOTH)}}`;
		await writeFile(snapshot, content);
		await writeFile(elsewhere, content);
		const swapping: FileSource = {
			async listFiles(path) {
				const listed = await nodeFiles.listFiles(path);
				await rm(snapshot);
				await symlink(elsewhere, snapshot);
				return listed;
			},
			readText: nodeFiles.readText,
		};
		expect(await readClaudeQuota(swapping, dir, T_12_00)).toBe("no-source");
	});
});

describe("nodeFiles.readText", () => {
	let root: string;
	beforeEach(async () => {
		root = await mkdtemp(join(tmpdir(), "aum-read-"));
	});
	afterEach(async () => {
		await rm(root, { recursive: true, force: true });
	});

	it("reads a regular file", async () => {
		await writeFile(join(root, "a.txt"), "héllo");
		expect(await nodeFiles.readText(join(root, "a.txt"))).toBe("héllo");
	});

	it("rejects a symbolic link", async () => {
		await writeFile(join(root, "target.txt"), "secret");
		await symlink(join(root, "target.txt"), join(root, "link.txt"));
		await expect(nodeFiles.readText(join(root, "link.txt"))).rejects.toThrow();
	});

	it("rejects a FIFO without waiting for a writer", async () => {
		const fifo = join(root, "pipe");
		execFileSync("mkfifo", [fifo]);
		await expect(nodeFiles.readText(fifo)).rejects.toThrow(
			/not a regular file/,
		);
	}, 2000);

	it("rejects a folder", async () => {
		await mkdir(join(root, "folder"));
		await expect(nodeFiles.readText(join(root, "folder"))).rejects.toThrow(
			/not a regular file/,
		);
	});
});
