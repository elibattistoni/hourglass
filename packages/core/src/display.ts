/**
 * Display rules shared by every UI (dashboard, status line). See
 * docs/ui-design.md, "Numbers and times".
 */

/**
 * How close to a whole number a value must be to count as that number:
 * a few steps of floating-point precision at its size. Wider than the error
 * of one arithmetic operation (57.00000000000001), far narrower than any real
 * usage (74.0000001 is real).
 */
const FLOAT_STEPS = 4;

/**
 * The percentage used as shown: rounded **up** to a whole number, so a UI
 * never shows less used than there is (40.2 → 41, 74.0000001 → 75,
 * 1e-7 → 1). 0 only for exactly 0, so any usage above 0 shows as at least 1.
 * From 1 up, a value within floating-point noise of a whole number counts as
 * that number (57.00000000000001 → 57).
 *
 * Takes a normalized value (0–100, as in `QuotaWindow.usedPercent`).
 */
export function shownUsedPercent(usedPercent: number): number {
	if (usedPercent <= 0) return 0;
	if (usedPercent < 1) return 1;
	const nearest = Math.round(usedPercent);
	const tolerance =
		FLOAT_STEPS * Number.EPSILON * Math.max(1, Math.abs(nearest));
	if (Math.abs(usedPercent - nearest) <= tolerance) return nearest;
	return Math.ceil(usedPercent);
}
