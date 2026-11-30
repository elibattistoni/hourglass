import { describe, expect, it } from "vitest";
import {
	DEFAULT_STALE_AFTER_SECONDS,
	glance,
	type QuotaReading,
	toToolUsage,
} from "../src/index.js";

const NOW = 1_796_040_000;

function reading(overrides: Partial<QuotaReading> = {}): QuotaReading {
	return {
		capturedAt: NOW - 120,
		plan: "plus",
		windows: {
			fiveHour: { usedPercent: 25, resetsAt: NOW + 3_600 },
			weekly: { usedPercent: 60, resetsAt: NOW + 86_400 },
		},
		...overrides,
	};
}

describe("toToolUsage", () => {
	it("normalizes fresh data as ok", () => {
		const usage = toToolUsage("codex", reading(), NOW);
		expect(usage).toMatchObject({ state: "ok", ageSeconds: 120, plan: "plus" });
		if (usage.state === "unavailable") throw new Error("expected data");
		expect(usage.windows.fiveHour).toEqual({
			kind: "fiveHour",
			state: "ok",
			usedPercent: 25,
			leftPercent: 75,
			resetsAt: NOW + 3_600,
		});
	});

	it("marks data older than the threshold as stale, in the tool and its windows", () => {
		const old = reading({ capturedAt: NOW - DEFAULT_STALE_AFTER_SECONDS - 1 });
		const usage = toToolUsage("codex", old, NOW);
		expect(usage.state).toBe("stale");
		if (usage.state === "unavailable") throw new Error("expected data");
		expect(usage.windows.fiveHour.state).toBe("stale");
		expect(usage.windows.fiveHour.leftPercent).toBe(75);
	});

	it("is not stale exactly at the threshold, and the threshold is configurable", () => {
		const atLimit = reading({ capturedAt: NOW - 600 });
		expect(
			toToolUsage("codex", atLimit, NOW, { staleAfterSeconds: 600 }).state,
		).toBe("ok");
		expect(
			toToolUsage("codex", atLimit, NOW, { staleAfterSeconds: 599 }).state,
		).toBe("stale");
	});

	it("counts a window whose reset time has passed as reset, even when stale", () => {
		const old = reading({
			capturedAt: NOW - 2 * DEFAULT_STALE_AFTER_SECONDS,
			windows: { fiveHour: { usedPercent: 90, resetsAt: NOW } },
		});
		const usage = toToolUsage("codex", old, NOW);
		if (usage.state === "unavailable") throw new Error("expected data");
		expect(usage.windows.fiveHour).toEqual({
			kind: "fiveHour",
			state: "reset",
			usedPercent: 0,
			leftPercent: 100,
			resetsAt: NOW,
		});
	});

	it("marks a missing window as unavailable", () => {
		const usage = toToolUsage("codex", reading({ windows: {} }), NOW);
		if (usage.state === "unavailable") throw new Error("expected data");
		expect(usage.windows.weekly).toEqual({
			kind: "weekly",
			state: "unavailable",
			usedPercent: null,
			leftPercent: null,
			resetsAt: null,
		});
	});

	it("clamps out-of-range percentages", () => {
		const usage = toToolUsage(
			"codex",
			reading({
				windows: {
					fiveHour: { usedPercent: 140, resetsAt: null },
					weekly: { usedPercent: -5, resetsAt: null },
				},
			}),
			NOW,
		);
		if (usage.state === "unavailable") throw new Error("expected data");
		expect(usage.windows.fiveHour.leftPercent).toBe(0);
		expect(usage.windows.weekly.leftPercent).toBe(100);
	});

	it("never reports a negative age when the clock is behind the data", () => {
		const usage = toToolUsage("codex", reading({ capturedAt: NOW + 30 }), NOW);
		expect(usage).toMatchObject({ state: "ok", ageSeconds: 0 });
	});

	it("passes an unavailable reason through", () => {
		expect(toToolUsage("claude", "no-source", NOW)).toEqual({
			tool: "claude",
			state: "unavailable",
			reason: "no-source",
		});
	});
});

describe("glance", () => {
	it("returns the window with the least left", () => {
		expect(glance(toToolUsage("codex", reading(), NOW))).toEqual({
			leftPercent: 40,
			window: "weekly",
		});
	});

	it("ignores unavailable windows", () => {
		const usage = toToolUsage(
			"codex",
			reading({ windows: { fiveHour: { usedPercent: 10, resetsAt: null } } }),
			NOW,
		);
		expect(glance(usage)).toEqual({ leftPercent: 90, window: "fiveHour" });
	});

	it("returns null when there is nothing to show", () => {
		expect(glance(toToolUsage("codex", "no-quota-data", NOW))).toBeNull();
		expect(
			glance(toToolUsage("codex", reading({ windows: {} }), NOW)),
		).toBeNull();
	});
});
