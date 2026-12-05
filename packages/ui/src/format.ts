/**
 * Display rules for numbers and times. See docs/ui-design.md, "Numbers and
 * times". Every function that depends on the current time takes it as `now`
 * (Unix seconds), so a view formats everything against one clock.
 */
import {
	isTimestamp,
	type QuotaWindow,
	shownUsedPercent,
	type WindowKind,
} from "@ai-usage-monitor/core";

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * How long each window lasts. Both sources name their windows by length
 * (Claude Code `five_hour` / `seven_day`, Codex 300 / 10080 minutes), so a
 * window's length follows from its kind.
 */
export const WINDOW_SECONDS: Record<WindowKind, number> = {
	fiveHour: 5 * HOUR,
	weekly: 7 * DAY,
};

/**
 * How much of a window's time has passed, 0–100 (not rounded): where the
 * pace mark sits on the bar. `null` when there is nothing to pace against:
 * no data, an unknown reset time, or a reset that has already happened.
 */
export function timePassedPercent(
	window: QuotaWindow,
	now: number,
): number | null {
	const { resetsAt } = window;
	if (window.state === "unavailable" || window.state === "reset") return null;
	if (window.usedPercent === null || !isTimestamp(resetsAt)) return null;
	if (resetsAt <= now) return null;
	const passed = 1 - (resetsAt - now) / WINDOW_SECONDS[window.kind];
	return Math.min(100, Math.max(0, passed * 100));
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DAYS_LONG = [
	"Sunday",
	"Monday",
	"Tuesday",
	"Wednesday",
	"Thursday",
	"Friday",
	"Saturday",
];
const MONTHS = [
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
const MONTHS_LONG = [
	"January",
	"February",
	"March",
	"April",
	"May",
	"June",
	"July",
	"August",
	"September",
	"October",
	"November",
	"December",
];

const pad = (n: number) => String(n).padStart(2, "0");
const dateOf = (t: number) => new Date(t * 1000);

/** How close a limit is to running out, from the shown percentage used. */
export type Level = "ok" | "low" | "critical" | "out";

export function levelOf(shownUsed: number): Level {
	if (shownUsed >= 100) return "out";
	if (shownUsed >= 90) return "critical";
	if (shownUsed >= 75) return "low";
	return "ok";
}

export const LEVEL_WORD: Record<Exclude<Level, "ok">, string> = {
	// Not just "Low": next to "78% used" it could read as low usage.
	low: "Low remaining",
	critical: "Almost out",
	out: "Limit reached",
};

export interface WindowDisplay {
	/** The percentage used as shown, or `null` when the window has no data. */
	shown: number | null;
	level: Level;
	/**
	 * The pill in the level-word slot: `Reset` when the reset time passed since
	 * capture (a reset and an unused limit both show 0%), else the level word.
	 */
	badge: string | null;
}

export function windowDisplay(window: QuotaWindow): WindowDisplay {
	if (window.state === "unavailable" || window.usedPercent === null) {
		return { shown: null, level: "ok", badge: null };
	}
	const shown = shownUsedPercent(window.usedPercent);
	const level = levelOf(shown);
	if (window.state === "reset") return { shown, level, badge: "Reset" };
	return { shown, level, badge: level === "ok" ? null : LEVEL_WORD[level] };
}

/** `14:40`, 24-hour clock, local time. */
export function clockTime(t: number): string {
	const d = dateOf(t);
	return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function startOfLocalDay(t: number): number {
	return dateOf(t).setHours(0, 0, 0, 0);
}

/**
 * `today, 14:40`, `tomorrow, 16:00`, else `Sat 5 Dec, 21:12`. Today and
 * tomorrow compare local calendar dates, not 24-hour spans.
 */
export function calendarTime(t: number, now: number): string {
	// Rounded: a day with a daylight-saving change is 23 or 25 hours long.
	const days = Math.round((startOfLocalDay(t) - startOfLocalDay(now)) / 864e5);
	if (days === 0) return `today, ${clockTime(t)}`;
	if (days === 1) return `tomorrow, ${clockTime(t)}`;
	const d = dateOf(t);
	return `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}, ${clockTime(t)}`;
}

/** `Wednesday 2 December 2026, 16:00`, for tooltips. */
export function exactTime(t: number): string {
	const d = dateOf(t);
	return `${DAYS_LONG[d.getDay()]} ${d.getDate()} ${MONTHS_LONG[d.getMonth()]} ${d.getFullYear()}, ${clockTime(t)}`;
}

/** `<1m`, `42m`, `2h`, `2h 14m`, `4d 8h`: whole units, rounded down. */
export function duration(seconds: number): string {
	const s = Math.floor(seconds);
	if (s < MINUTE) return "<1m";
	if (s < HOUR) return `${Math.floor(s / MINUTE)}m`;
	if (s < DAY) {
		const h = Math.floor(s / HOUR);
		const m = Math.floor((s % HOUR) / MINUTE);
		return m ? `${h}h ${m}m` : `${h}h`;
	}
	const d = Math.floor(s / DAY);
	const h = Math.floor((s % DAY) / HOUR);
	return h ? `${d}d ${h}h` : `${d}d`;
}

/**
 * A reset time split into its lead-in and the time itself, which the views
 * emphasise: `resets in` **2h 14m**, `resets` **Wed 16:00**, `reset at`
 * **12:40**. `time` is `null` when the reset time is unknown.
 */
export interface ResetText {
	lead: string;
	time: string | null;
}

export function resetText(resetsAt: number | null, now: number): ResetText {
	if (!isTimestamp(resetsAt)) return { lead: "reset time unknown", time: null };
	const s = resetsAt - now;
	if (s <= 0) return { lead: "reset at ", time: clockTime(resetsAt) };
	if (s < DAY) return { lead: "resets in ", time: duration(s) };
	const d = dateOf(resetsAt);
	// From 6 days away the date is added, so next week's same weekday is clear.
	const day =
		s >= 6 * DAY
			? `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`
			: DAYS[d.getDay()];
	return { lead: "resets ", time: `${day} ${clockTime(resetsAt)}` };
}

/** `just now`, `2 min ago`, `3 h ago`, `2 d ago`. */
export function ageText(ageSeconds: number): string {
	if (ageSeconds < MINUTE) return "just now";
	if (ageSeconds < HOUR) return `${Math.floor(ageSeconds / MINUTE)} min ago`;
	if (ageSeconds < DAY) return `${Math.floor(ageSeconds / HOUR)} h ago`;
	return `${Math.floor(ageSeconds / DAY)} d ago`;
}

const compactFormat = new Intl.NumberFormat("en", {
	notation: "compact",
	maximumSignificantDigits: 3,
});

/** `950`, `12.4k`, `310k`, `1.24M`. */
export function compactNumber(n: number): string {
	return compactFormat.format(n).replace("K", "k");
}

/** `1,240,000`, for tooltips. */
export function fullNumber(n: number): string {
	return n.toLocaleString("en");
}
