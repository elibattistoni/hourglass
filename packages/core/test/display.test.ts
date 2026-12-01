import { describe, expect, it } from "vitest";
import { shownUsedPercent } from "../src/display.js";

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
});
