import type { ToolId, ToolUsage } from "@ai-usage-monitor/core";
import { parseUsageMessage, windowDisplay } from "@ai-usage-monitor/ui";
import { SAMPLE_NOW } from "@ai-usage-monitor/ui/samples";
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
const ORIGIN = SAMPLE_NOW;
const TOOLS: ToolId[] = ["claude", "codex"];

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

/** Demo times from `ORIGIN`, every `step` seconds, for `span` seconds. */
const times = (span: number, step: number) =>
	Array.from(
		{ length: Math.floor(span / step) + 1 },
		(_, i) => ORIGIN + i * step,
	);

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
	it("is well formed at every moment of 8 days, by the UI's own checks", () => {
		for (const t of times(8 * DAY, 7 * MIN)) {
			const data = typicalDay(t, ORIGIN);
			expect(roundTrip(data), `at ${t}`).not.toBeNull();
			for (const tool of TOOLS) {
				for (const row of data.tokens[tool] ?? []) {
					expect(Number.isInteger(row.today)).toBe(true);
					expect(row.today).toBeGreaterThanOrEqual(0);
					expect(row.today).toBeLessThanOrEqual(row.week);
				}
			}
		}
	});

	it("never shows less used within one window as time goes on", () => {
		for (const tool of TOOLS) {
			let last = readingAt(tool, ORIGIN, ORIGIN);
			for (const t of times(8 * DAY, 2 * MIN)) {
				const next = readingAt(tool, t, ORIGIN);
				for (const kind of ["fiveHour", "weekly"] as const) {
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
		for (const t of times(3 * HOUR, MIN)) {
			const usage = typicalDay(t, ORIGIN).snapshot.tools.codex;
			if (usage.state === "unavailable") throw new Error("no data");
			const window = usage.windows.fiveHour;
			seen.add(
				window.state === "reset" ? "reset" : windowDisplay(window).level,
			);
		}
		expect([...seen]).toEqual(["ok", "low", "critical", "out", "reset"]);
		// The whole story plays within about 1.5 minutes at the demo's speed.
		expect((3 * HOUR) / SPEED).toBe(90);
	});

	it("starts the same whenever the page opens, with tokens for several models", () => {
		const a = typicalDay(ORIGIN, ORIGIN);
		const b = typicalDay(ORIGIN + 3 * DAY, ORIGIN + 3 * DAY);
		const used = (u: ToolUsage) =>
			u.state === "unavailable" ? null : u.windows.fiveHour.usedPercent;
		expect(used(a.snapshot.tools.codex)).toBe(used(b.snapshot.tools.codex));
		expect(a.tokens.claude?.map((r) => r.model)).toEqual([
			"claude-opus-5-5",
			"claude-sonnet-5-5",
			"claude-haiku-5-5",
		]);
		expect(a.tokens.codex?.map((r) => r.model)).toEqual([
			"gpt-6.2-sol",
			"gpt-6.2-astra",
		]);
	});

	it("counts no tokens for a week that has reset since the last reading", () => {
		// A moment right after Claude's weekly reset, before a new reading (the
		// week turns in an idle gap on day 3).
		const t = times(8 * DAY, MIN).find((s) => {
			const r = readingAt("claude", s, ORIGIN);
			return (r.windows.weekly?.resetsAt ?? Infinity) <= s;
		});
		expect(t).toBeDefined();
		expect(tokensAt("claude", t as number, ORIGIN)).toEqual([]);
	});
});

describe("SCENARIOS", () => {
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

	it("each show their state", () => {
		const tools = (id: Parameters<typeof scenario>[0]) =>
			scenario(id).data(SAMPLE_NOW)?.snapshot.tools;
		const level = (u: ToolUsage | undefined, kind: "fiveHour" | "weekly") =>
			u === undefined || u.state === "unavailable"
				? null
				: windowDisplay(u.windows[kind]).level;
		expect(level(tools("low")?.claude, "fiveHour")).toBe("low");
		expect(level(tools("low")?.codex, "weekly")).toBe("critical");
		expect(level(tools("limit")?.codex, "fiveHour")).toBe("out");
		expect(tools("stale")?.claude.state).toBe("stale");
		expect(tools("stale")?.codex.state).toBe("stale");
		expect(tools("not-set-up")?.codex).toEqual({
			tool: "codex",
			state: "unavailable",
			reason: "no-source",
		});
	});
});

describe("demo clock", () => {
	const start = SAMPLE_NOW * 1000;

	it("starts at the real time and runs SPEED times faster", () => {
		const clock = startClock(start);
		expect(clockNow(clock, start)).toBe(SAMPLE_NOW);
		expect(clockNow(clock, start + 1000)).toBe(SAMPLE_NOW + SPEED);
		expect(clockNow(clock, start + 1500)).toBe(SAMPLE_NOW + 1.5 * SPEED);
	});

	it("stands still while paused and goes on from there", () => {
		const paused = togglePlaying(startClock(start), start + 2000);
		expect(paused.playing).toBe(false);
		expect(clockNow(paused, start + 60_000)).toBe(SAMPLE_NOW + 2 * SPEED);
		const playing = togglePlaying(paused, start + 60_000);
		expect(clockNow(playing, start + 61_000)).toBe(SAMPLE_NOW + 3 * SPEED);
	});
});
