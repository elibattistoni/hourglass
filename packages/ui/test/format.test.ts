import type { QuotaWindow } from "@ai-usage-monitor/core";
import { describe, expect, it } from "vitest";
import {
	ageText,
	calendarTime,
	clockTime,
	compactNumber,
	duration,
	exactTime,
	fullNumber,
	levelOf,
	resetText,
	timePassedPercent,
	windowDisplay,
} from "../src/format";

// Local times, like the mockup: Tue 1 Dec 2026, 13:15.
const at = (day: number, h: number, m: number, s = 0) =>
	Math.floor(new Date(2026, 11, day, h, m, s).getTime() / 1000);
const NOW = at(1, 13, 15);
const MIN = 60;
const HOUR = 3600;
const DAY = 86400;

const joined = (r: { lead: string; time: string | null }) =>
	r.time === null ? r.lead : `${r.lead}${r.time}`;

function win(overrides: Partial<QuotaWindow>): QuotaWindow {
	return {
		kind: "fiveHour",
		state: "ok",
		usedPercent: 10,
		leftPercent: 90,
		resetsAt: NOW + HOUR,
		...overrides,
	};
}

describe("levelOf", () => {
	it.each([
		[0, "ok"],
		[74, "ok"],
		[75, "low"],
		[89, "low"],
		[90, "critical"],
		[99, "critical"],
		[100, "out"],
	] as const)("%d → %s", (shown, level) => {
		expect(levelOf(shown)).toBe(level);
	});
});

describe("windowDisplay", () => {
	it("rounds up and takes the level from the shown number", () => {
		expect(windowDisplay(win({ usedPercent: 74.0000001 }))).toEqual({
			shown: 75,
			level: "low",
			badge: "Low remaining",
		});
		expect(windowDisplay(win({ usedPercent: 74.00000000000001 }))).toEqual({
			shown: 74,
			level: "ok",
			badge: null,
		});
		expect(windowDisplay(win({ usedPercent: 89.1 }))).toMatchObject({
			shown: 90,
			badge: "Almost out",
		});
		expect(windowDisplay(win({ usedPercent: 99.1 }))).toMatchObject({
			shown: 100,
			badge: "Limit reached",
		});
		expect(windowDisplay(win({ usedPercent: 0.4 }))).toMatchObject({
			shown: 1,
		});
	});

	it("keeps the level word on stale data", () => {
		expect(
			windowDisplay(win({ state: "stale", usedPercent: 81 })),
		).toMatchObject({ shown: 81, badge: "Low remaining" });
	});

	it("shows Reset, not a level word, for a reset window", () => {
		expect(
			windowDisplay(win({ state: "reset", usedPercent: 0, leftPercent: 100 })),
		).toEqual({ shown: 0, level: "ok", badge: "Reset" });
	});

	it("has no number for an unavailable window", () => {
		expect(
			windowDisplay(
				win({
					state: "unavailable",
					usedPercent: null,
					leftPercent: null,
					resetsAt: null,
				}),
			),
		).toEqual({ shown: null, level: "ok", badge: null });
	});
});

describe("timePassedPercent", () => {
	it.each([
		["5 hours left of 5", "fiveHour", 5 * HOUR, 0],
		["2h 13m left of 5 hours", "fiveHour", 2 * HOUR + 13 * MIN, 55.67],
		["47m left of 5 hours", "fiveHour", 47 * MIN, 84.33],
		["1 s left of 5 hours", "fiveHour", 1, 99.99],
		["25h 28m left of a week", "weekly", 25 * HOUR + 28 * MIN, 84.84],
		[
			"5d 15h 48m left of a week",
			"weekly",
			5 * DAY + 15 * HOUR + 48 * MIN,
			19.17,
		],
	] as const)("%s", (_, kind, left, expected) => {
		const passed = timePassedPercent(win({ kind, resetsAt: NOW + left }), NOW);
		expect(passed).toBeCloseTo(expected, 2);
	});

	it("clamps a reset further away than the window lasts to 0", () => {
		expect(timePassedPercent(win({ resetsAt: NOW + 6 * HOUR }), NOW)).toBe(0);
	});

	it("keeps pacing stale data: time passes anyway", () => {
		expect(
			timePassedPercent(win({ state: "stale", resetsAt: NOW + HOUR }), NOW),
		).toBeCloseTo(80, 5);
	});

	it.each([
		[
			"no data",
			win({
				state: "unavailable",
				usedPercent: null,
				leftPercent: null,
				resetsAt: null,
			}),
		],
		["an unknown reset time", win({ resetsAt: null })],
		["a reset time a Date can't hold", win({ resetsAt: 1e20 })],
		[
			"a reset that happened",
			win({
				state: "reset",
				usedPercent: 0,
				leftPercent: 100,
				resetsAt: NOW - MIN,
			}),
		],
		["a reset time that is now", win({ resetsAt: NOW })],
	])("is null for %s", (_, w) => {
		expect(timePassedPercent(w, NOW)).toBeNull();
	});
});

describe("resetText", () => {
	it.each([
		[30, "resets in <1m"],
		[42 * MIN, "resets in 42m"],
		[2 * HOUR, "resets in 2h"],
		[2 * HOUR + 14 * MIN, "resets in 2h 14m"],
		[DAY - 1, "resets in 23h 59m"],
		[DAY, "resets Wed 13:15"],
		[5 * DAY + 19 * HOUR + 45 * MIN, "resets Mon 09:00"],
		[6 * DAY - 1, "resets Mon 13:14"],
		[6 * DAY, "resets Mon 7 Dec 13:15"],
	])("%d s ahead → %s", (ahead, text) => {
		expect(joined(resetText(NOW + ahead, NOW))).toBe(text);
	});

	it("splits off the time so the views can emphasise it", () => {
		expect(resetText(NOW + 2 * HOUR + 14 * MIN, NOW)).toEqual({
			lead: "resets in ",
			time: "2h 14m",
		});
		expect(resetText(at(2, 16, 0), NOW)).toEqual({
			lead: "resets ",
			time: "Wed 16:00",
		});
	});

	it("says when a passed reset happened", () => {
		expect(resetText(NOW - 35 * MIN, NOW)).toEqual({
			lead: "reset at ",
			time: "12:40",
		});
		expect(joined(resetText(NOW, NOW))).toBe("reset at 13:15");
	});

	it.each([null, 1e20, -1e20, Number.NaN])(
		"says the time is unknown for %s",
		(t) => {
			expect(resetText(t, NOW)).toEqual({
				lead: "reset time unknown",
				time: null,
			});
		},
	);
});

describe("calendarTime", () => {
	it("names today and tomorrow by local calendar date", () => {
		expect(calendarTime(at(1, 14, 40), NOW)).toBe("today, 14:40");
		expect(calendarTime(at(1, 23, 59), NOW)).toBe("today, 23:59");
		expect(calendarTime(at(2, 0, 1), NOW)).toBe("tomorrow, 00:01");
		expect(calendarTime(at(2, 16, 0), NOW)).toBe("tomorrow, 16:00");
		expect(calendarTime(at(5, 21, 12), NOW)).toBe("Sat 5 Dec, 21:12");
		expect(calendarTime(at(30, 9, 5) - 0, at(1, 0, 0))).toBe(
			"Wed 30 Dec, 09:05",
		);
	});

	it("uses the same now after midnight", () => {
		const late = at(1, 23, 59, 59);
		expect(calendarTime(at(2, 0, 30), late)).toBe("tomorrow, 00:30");
		expect(calendarTime(at(2, 0, 30), late + 1)).toBe("today, 00:30");
	});
});

describe("times and numbers", () => {
	it("formats clock and exact times", () => {
		expect(clockTime(at(1, 9, 5))).toBe("09:05");
		expect(exactTime(at(2, 16, 0))).toBe("Wednesday 2 December 2026, 16:00");
	});

	it.each([
		[0, "<1m"],
		[59, "<1m"],
		[60, "1m"],
		[HOUR + 59, "1h"],
		[25 * HOUR, "1d 1h"],
		[4 * DAY, "4d"],
	])("duration %d s → %s", (s, text) => {
		expect(duration(s)).toBe(text);
	});

	it.each([
		[20, "just now"],
		[59, "just now"],
		[2 * MIN, "2 min ago"],
		[59 * MIN, "59 min ago"],
		[3 * HOUR, "3 h ago"],
		[26 * HOUR, "1 d ago"],
	])("age %d s → %s", (s, text) => {
		expect(ageText(s)).toBe(text);
	});

	it.each([
		[950, "950"],
		[12400, "12.4k"],
		[310000, "310k"],
		[1240000, "1.24M"],
		[8900000, "8.9M"],
	])("token count %d → %s", (n, text) => {
		expect(compactNumber(n)).toBe(text);
	});

	it("prints the exact count for tooltips", () => {
		expect(fullNumber(1240000)).toBe("1,240,000");
	});
});
