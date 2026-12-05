import { describe, expect, it } from "vitest";
import { clockTime, resetClock, shownUsedPercent } from "../src/display.js";

describe("shownUsedPercent", () => {
	it("rounds up, so it never shows less used than there is", () => {
		expect(shownUsedPercent(40.2)).toBe(41);
		expect(shownUsedPercent(74.1)).toBe(75);
		expect(shownUsedPercent(99.1)).toBe(100);
		expect(shownUsedPercent(0.4)).toBe(1);
	});

	it("keeps whole numbers and the ends of the range", () => {
		expect(shownUsedPercent(0)).toBe(0);
		expect(shownUsedPercent(41)).toBe(41);
		expect(shownUsedPercent(100)).toBe(100);
	});

	it("shows any real usage, however small", () => {
		expect(shownUsedPercent(1e-7)).toBe(1);
		expect(shownUsedPercent(Number.MIN_VALUE)).toBe(1);
	});

	it("rounds up tiny fractions above a level threshold, so warnings aren't skipped", () => {
		expect(shownUsedPercent(74.0000001)).toBe(75);
		expect(shownUsedPercent(89.0000001)).toBe(90);
		expect(shownUsedPercent(99.0000001)).toBe(100);
	});

	it("ignores float noise instead of rounding it up", () => {
		expect(shownUsedPercent(57.00000000000001)).toBe(57);
		// Twenty 0.1s added one by one: 2.0000000000000004.
		const sum = Array.from({ length: 20 }, () => 0.1).reduce(
			(a, b) => a + b,
			0,
		);
		expect(sum).not.toBe(2);
		expect(shownUsedPercent(sum)).toBe(2);
		expect(shownUsedPercent(100 - 1e-14)).toBe(100);
	});

	// One floating-point step for values from 64 to 128. The tolerance is
	// 4 × Number.EPSILON × the whole number: 4 steps at 64, 4.6 at 74, 5.6 at
	// 89, 6.2 at 99. These pairs pin the factor and the inclusive comparison.
	const STEP = 2 ** -46;
	it.each([
		[64, 4, 64],
		[64, 5, 65],
		[74, 4, 74],
		[74, 5, 75],
		[89, 5, 89],
		[89, 6, 90],
		[99, 6, 99],
		[99, 7, 100],
	])("%i + %i steps shows %i", (whole, steps, shown) => {
		expect(shownUsedPercent(whole + steps * STEP)).toBe(shown);
	});
});

/** Unix seconds for a local time in December 2026 (1 Dec is a Tuesday). */
const at = (day: number, h: number, m = 0) =>
	Math.floor(new Date(2026, 11, day, h, m).getTime() / 1000);

describe("clockTime", () => {
	it("is a 24-hour local clock with two-digit hours and minutes", () => {
		expect(clockTime(at(1, 9, 5))).toBe("09:05");
		expect(clockTime(at(1, 16, 45))).toBe("16:45");
		expect(clockTime(at(1, 0, 0))).toBe("00:00");
	});
});

describe("resetClock", () => {
	const now = at(1, 14, 32); // Tue 1 Dec, 14:32

	it("is the clock time when the reset is less than 24 hours away", () => {
		expect(resetClock(at(1, 16, 45), now)).toBe("16:45");
		// Tomorrow, but under 24 hours away: the clock alone is clear.
		expect(resetClock(at(2, 14, 31), now)).toBe("14:31");
	});

	it("adds the weekday from 24 hours away", () => {
		expect(resetClock(at(2, 14, 32), now)).toBe("Wed 14:32");
		expect(resetClock(at(2, 16, 0), now)).toBe("Wed 16:00");
		expect(resetClock(at(6, 18, 0), now)).toBe("Sun 18:00");
	});

	it("adds the date from 6 days away, so next week's weekday is clear", () => {
		expect(resetClock(at(7, 14, 31), now)).toBe("Mon 14:31");
		expect(resetClock(at(7, 14, 32), now)).toBe("Mon 7 Dec 14:32");
		expect(resetClock(at(8, 16, 0), now)).toBe("Tue 8 Dec 16:00");
	});

	it("is null when the reset time is unknown or not in the future", () => {
		expect(resetClock(null, now)).toBeNull();
		expect(resetClock(Number.NaN, now)).toBeNull();
		expect(resetClock(1e20, now)).toBeNull();
		expect(resetClock(now, now)).toBeNull();
		expect(resetClock(now - 60, now)).toBeNull();
	});
});
