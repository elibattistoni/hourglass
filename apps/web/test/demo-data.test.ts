import {
	DEFAULT_STALE_AFTER_SECONDS,
	localPeriods,
	type ToolId,
	type ToolUsage,
	WINDOW_KINDS,
} from "@ai-usage-monitor/core";
import {
	parseUsageMessage,
	type TokenRow,
	windowDisplay,
} from "@ai-usage-monitor/ui";
import { at, SAMPLE_NOW } from "@ai-usage-monitor/ui/samples";
import { describe, expect, it } from "vitest";
import { clockNow, SPEED, startClock, togglePlaying } from "../src/demo/clock";
import {
	burstCurve,
	type DemoData,
	readingAt,
	SCENARIOS,
	scenario,
	tokensAt,
	typicalDay,
} from "../src/demo/data";

const MIN = 60;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** Tuesday 1 December 2026, 13:15 local time. */
const ORIGIN = SAMPLE_NOW;
const TOOLS: ToolId[] = ["claude", "codex"];
const MODELS: Record<ToolId, string[]> = {
	claude: ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"],
	codex: ["gpt-6.2-sol", "gpt-6.2-astra"],
};

/** The data as the server would send it, through the UI's checked parser. */
function roundTrip(data: DemoData) {
	const { generatedAt, tools } = data.snapshot;
	return parseUsageMessage(
		JSON.stringify({
			generatedAt,
			tools: { claude: { usage: tools.claude }, codex: { usage: tools.codex } },
		}),
	);
}

/** Times every `step` seconds from `from` to `to`. */
const times = (from: number, to: number, step: number) =>
	Array.from(
		{ length: Math.floor((to - from) / step) + 1 },
		(_, i) => from + i * step,
	);

/** Three days before the story's start (negative window numbers) to eight after. */
const SPAN = times(ORIGIN - 3 * DAY, ORIGIN + 8 * DAY, 7 * MIN);

const available = (u: ToolUsage) => {
	if (u.state === "unavailable") throw new Error(`${u.tool}: no data`);
	return u;
};

const sum = (rows: TokenRow[], key: "today" | "week") =>
	rows.reduce((n, r) => n + r[key], 0);

describe("burstCurve", () => {
	it("goes from 0 to 1 without ever going down", () => {
		expect(burstCurve(0, 4)).toBe(0);
		expect(burstCurve(1, 4)).toBeCloseTo(1, 12);
		let last = 0;
		for (let i = 1; i <= 1000; i += 1) {
			const y = burstCurve(i / 1000, 4);
			expect(y).toBeGreaterThanOrEqual(last - 1e-12);
			last = y;
		}
	});
});

describe("typicalDay", () => {
	it("is well formed at every moment, by the UI's own checks, before the story's start too", () => {
		for (const t of SPAN) {
			expect(roundTrip(typicalDay(t, ORIGIN)), `at ${t}`).not.toBeNull();
		}
	});

	it("is never old data, and a window is reset exactly from its reset time", () => {
		for (const t of SPAN) {
			for (const tool of TOOLS) {
				const usage = available(typicalDay(t, ORIGIN).snapshot.tools[tool]);
				expect(usage.state).toBe("ok");
				expect(usage.ageSeconds).toBeLessThanOrEqual(
					DEFAULT_STALE_AFTER_SECONDS,
				);
				for (const kind of WINDOW_KINDS) {
					const { state, resetsAt } = usage.windows[kind];
					expect(resetsAt).not.toBeNull();
					expect(state === "reset").toBe((resetsAt as number) <= t);
				}
			}
		}
		// At the threshold: Codex's first 5-hour window.
		const resetsAt = readingAt("codex", ORIGIN, ORIGIN).windows.fiveHour
			?.resetsAt as number;
		const fiveHour = (t: number) =>
			available(typicalDay(t, ORIGIN).snapshot.tools.codex).windows.fiveHour
				.state;
		expect(fiveHour(resetsAt - 1)).toBe("ok");
		expect(fiveHour(resetsAt)).toBe("reset");
	});

	it("never shows less used within one window as time goes on", () => {
		for (const tool of TOOLS) {
			let last = readingAt(tool, ORIGIN - 3 * DAY, ORIGIN);
			for (const t of times(ORIGIN - 3 * DAY, ORIGIN + 8 * DAY, 2 * MIN)) {
				const next = readingAt(tool, t, ORIGIN);
				for (const kind of WINDOW_KINDS) {
					const a = last.windows[kind];
					const b = next.windows[kind];
					if (a !== undefined && b !== undefined && a.resetsAt === b.resetsAt) {
						expect(b.usedPercent).toBeGreaterThanOrEqual(a.usedPercent);
					}
				}
				expect(next.capturedAt).toBeLessThanOrEqual(t);
				expect(next.capturedAt).toBeGreaterThanOrEqual(last.capturedAt);
				last = next;
			}
		}
	});

	it("takes Codex through every level and a reset within 3 demo hours", () => {
		const seen = new Set<string>();
		for (const t of times(ORIGIN, ORIGIN + 3 * HOUR, MIN)) {
			const window = available(typicalDay(t, ORIGIN).snapshot.tools.codex)
				.windows.fiveHour;
			seen.add(
				window.state === "reset" ? "reset" : windowDisplay(window).level,
			);
		}
		expect([...seen]).toEqual(["ok", "low", "critical", "out", "reset"]);
		// The whole story plays within about 1.5 minutes at the demo's speed.
		expect((3 * HOUR) / SPEED).toBe(90);
	});

	it("starts the same whenever the page opens", () => {
		const a = typicalDay(ORIGIN, ORIGIN).snapshot.tools.codex;
		const b = typicalDay(ORIGIN + 3 * DAY, ORIGIN + 3 * DAY).snapshot.tools
			.codex;
		expect(available(a).windows.fiveHour.usedPercent).toBe(
			available(b).windows.fiveHour.usedPercent,
		);
	});
});

describe("tokensAt", () => {
	const MONDAY = at(7, 0, 0);

	it("counts this week from Monday 00:00 and today from midnight, like the live app", () => {
		for (const tool of TOOLS) {
			// Sunday night: every model, today part of the week.
			const sunday = tokensAt(tool, MONDAY - MIN, ORIGIN);
			expect(sunday.map((r) => r.model)).toEqual(MODELS[tool]);
			expect(sum(sunday, "today")).toBeGreaterThan(0);
			expect(sum(sunday, "week")).toBeGreaterThan(sum(sunday, "today"));
			// Monday 00:00: a new week and a new day, nothing yet.
			expect(tokensAt(tool, MONDAY, ORIGIN)).toEqual([]);
			// Monday morning: today is the whole week, row by row.
			const monday = tokensAt(tool, MONDAY + 10 * HOUR, ORIGIN);
			expect(monday.map((r) => r.model)).toEqual(MODELS[tool]);
			for (const row of monday) expect(row.today).toBe(row.week);
			// Tuesday morning: today starts again, the week goes on.
			const tuesday = tokensAt(tool, MONDAY + DAY + 2 * HOUR, ORIGIN);
			expect(sum(tuesday, "week")).toBeGreaterThan(sum(tuesday, "today"));
		}
	});

	it("never goes down within a day or a week, whatever the limits' resets", () => {
		for (const tool of TOOLS) {
			let last: { t: number; rows: TokenRow[] } | null = null;
			let quotaResets = 0;
			for (const t of SPAN) {
				const rows = tokensAt(tool, t, ORIGIN);
				for (const row of rows) {
					expect(Number.isInteger(row.today)).toBe(true);
					expect(row.today).toBeGreaterThanOrEqual(0);
					expect(row.today).toBeLessThanOrEqual(row.week);
				}
				if (last !== null) {
					const a = localPeriods(last.t);
					const b = localPeriods(t);
					if (a.weekStart === b.weekStart) {
						expect(sum(rows, "week")).toBeGreaterThanOrEqual(
							sum(last.rows, "week"),
						);
					}
					if (a.dayStart === b.dayStart) {
						expect(sum(rows, "today")).toBeGreaterThanOrEqual(
							sum(last.rows, "today"),
						);
					}
					const before = readingAt(tool, last.t, ORIGIN).windows.weekly;
					const after = readingAt(tool, t, ORIGIN).windows.weekly;
					if (before?.resetsAt !== after?.resetsAt) quotaResets += 1;
				}
				last = { t, rows };
			}
			// The span crosses weekly limit resets, which tokens ignore.
			expect(quotaResets).toBeGreaterThan(0);
		}
	});
});

describe("SCENARIOS", () => {
	const tools = (id: Parameters<typeof scenario>[0]) =>
		scenario(id).data(SAMPLE_NOW)?.snapshot.tools;
	const levels = (u: ToolUsage | undefined) =>
		u === undefined || u.state === "unavailable"
			? []
			: WINDOW_KINDS.map((kind) => windowDisplay(u.windows[kind]).level);

	it("are well formed, except Connecting, which has no data yet", () => {
		for (const s of SCENARIOS) {
			const data = s.data(SAMPLE_NOW);
			if (s.id === "connecting") {
				expect(data).toBeNull();
				continue;
			}
			expect(data).not.toBeNull();
			expect(roundTrip(data as DemoData), s.id).not.toBeNull();
		}
	});

	it("apply to both tools", () => {
		const low = tools("low");
		for (const tool of TOOLS) {
			expect(
				levels(low?.[tool]).some((l) => l !== "ok"),
				tool,
			).toBe(true);
		}
		const limit = tools("limit");
		expect(levels(limit?.claude)).toEqual(["ok", "out"]);
		expect(levels(limit?.codex)).toEqual(["out", "ok"]);
		for (const tool of TOOLS) {
			const stale = available(tools("stale")?.[tool] as ToolUsage);
			expect(stale.state).toBe("stale");
			expect(stale.ageSeconds).toBeGreaterThan(DEFAULT_STALE_AFTER_SECONDS);
			expect(tools("not-set-up")?.[tool]).toEqual({
				tool,
				state: "unavailable",
				reason: "no-source",
			});
		}
	});

	it("Connection lost holds only readings older than the last message", () => {
		const lastMessage = SAMPLE_NOW;
		for (const tool of TOOLS) {
			const usage = available(
				scenario("lost").data(lastMessage)?.snapshot.tools[tool] as ToolUsage,
			);
			expect(usage.capturedAt).toBeLessThan(lastMessage);
		}
	});
});

describe("demo clock", () => {
	const wall = SAMPLE_NOW * 1000;
	const mono = 5000;

	it("starts at the real date and runs SPEED times faster on the monotonic clock", () => {
		const clock = startClock(wall, mono);
		expect(clockNow(clock, mono)).toBe(SAMPLE_NOW);
		expect(clockNow(clock, mono + 1000)).toBe(SAMPLE_NOW + SPEED);
		expect(clockNow(clock, mono + 1500)).toBe(SAMPLE_NOW + 1.5 * SPEED);
		// A monotonic time before the start (can't happen) doesn't go back.
		expect(clockNow(clock, mono - 1000)).toBe(SAMPLE_NOW);
	});

	it("stands still while paused and goes on from there", () => {
		const paused = togglePlaying(startClock(wall, mono), mono + 2000);
		expect(paused.playing).toBe(false);
		expect(clockNow(paused, mono + 60_000)).toBe(SAMPLE_NOW + 2 * SPEED);
		const playing = togglePlaying(paused, mono + 60_000);
		expect(clockNow(playing, mono + 61_000)).toBe(SAMPLE_NOW + 3 * SPEED);
	});
});
