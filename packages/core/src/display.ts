/**
 * Display rules shared by every UI (dashboard, status line). See
 * docs/ui-design.md, "Numbers and times".
 */
import { isTimestamp } from "./guards.js";

/**
 * The tolerance factor: a value counts as the whole number n when it is
 * within FLOAT_STEPS × Number.EPSILON × n of it. That scales with n, so it is
 * 4 floating-point steps at 64 but about 4.6 at 74 and 6.2 at 99. It absorbs
 * representation and rounding error (57.00000000000001) and keeps real
 * fractions such as 74.0000001.
 */
const FLOAT_STEPS = 4;

/**
 * The percentage used as shown: rounded **up** to a whole number (40.2 → 41,
 * 74.0000001 → 75), so a UI doesn't show less used than there is. 0 only for
 * exactly 0; anything in (0, 1) shows 1 (1e-7 → 1).
 *
 * One deliberate exception: from 1 up, a value within the tolerance above of
 * a whole number shows as that number, because it can't be told apart from
 * floating-point noise. So 57.00000000000001 and 74.00000000000001 show 57 and
 * 74, whether the source wrote them or arithmetic produced them.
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

const DAY_SECONDS = 24 * 60 * 60;

export const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export const MONTHS = [
	"Jan",
	"Feb",
	"Mar",
	"Apr",
	"May",
	"Jun",
	"Jul",
	"Aug",
	"Sep",
	"Oct",
	"Nov",
	"Dec",
];

const pad = (n: number) => String(n).padStart(2, "0");

/** `14:40`, 24-hour clock, local time. Takes Unix seconds. */
export function clockTime(t: number): string {
	const d = new Date(t * 1000);
	return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * When a window resets, as a clock time that doesn't go stale: `16:45` when
 * it's less than 24 hours away, else `Wed 16:00`, and from 6 days away with
 * the date (`Wed 9 Dec 16:00`), so next week's same weekday is clear. `null`
 * when the reset time is unknown or not after `now`.
 */
export function resetClock(
	resetsAt: number | null,
	now: number,
): string | null {
	if (!isTimestamp(resetsAt)) return null;
	const s = resetsAt - now;
	if (s <= 0) return null;
	if (s < DAY_SECONDS) return clockTime(resetsAt);
	const d = new Date(resetsAt * 1000);
	const day =
		s >= 6 * DAY_SECONDS
			? `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`
			: DAYS[d.getDay()];
	return `${day} ${clockTime(resetsAt)}`;
}
