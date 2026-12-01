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

	it("ignores float noise instead of rounding it up", () => {
		expect(shownUsedPercent(57.00000000000001)).toBe(57);
		expect(shownUsedPercent(0.1 + 0.2 + 29.7)).toBe(30);
	});
});
