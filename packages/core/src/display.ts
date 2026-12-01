/**
 * Display rules shared by every UI (dashboard, status line). See
 * docs/ui-design.md, "Numbers and times".
 */

/**
 * The percentage used as shown: rounded **up** to a whole number, so a UI
 * never shows less used than there is (40.2 → 41). 0 only when nothing is
 * used. Float noise is removed first, so 57.00000000000001 shows as 57.
 */
export function shownUsedPercent(usedPercent: number): number {
	return Math.ceil(Math.round(usedPercent * 1e6) / 1e6);
}
