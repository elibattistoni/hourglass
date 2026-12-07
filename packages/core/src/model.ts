/**
 * Normalized usage model shared by every tool (Claude Code, Codex) and every UI.
 *
 * Times are Unix seconds. Percentages are 0–100 and are not rounded here;
 * rounding is a display concern.
 */

export type ToolId = "claude" | "codex";

/** The two quota windows both providers report. */
export type WindowKind = "fiveHour" | "weekly";

export const WINDOW_KINDS: readonly WindowKind[] = ["fiveHour", "weekly"];

/**
 * - `ok`: fresh data.
 * - `stale`: last known value, but the data is older than the stale threshold.
 * - `reset`: the reset time has passed since the data was captured, so the
 *   window counts as fully available (100% left) until new data arrives.
 * - `unavailable`: the source has no value for this window.
 */
export type WindowState = "ok" | "stale" | "reset" | "unavailable";

export interface QuotaWindow {
	kind: WindowKind;
	state: WindowState;
	/** `null` only when `state` is `unavailable`. */
	usedPercent: number | null;
	/** `null` only when `state` is `unavailable`. */
	leftPercent: number | null;
	/** When the window resets, as reported; `null` if not reported. */
	resetsAt: number | null;
}

/** Why a tool has no data at all. */
export type UnavailableReason =
	/** No log or snapshot exists (tool not installed or never used). */
	| "no-source"
	/** Sources exist but none holds a usable quota entry. */
	| "no-quota-data";

export interface UnavailableUsage {
	tool: ToolId;
	state: "unavailable";
	reason: UnavailableReason;
}

export interface AvailableUsage {
	tool: ToolId;
	/** `stale` when the data is older than the stale threshold. */
	state: "ok" | "stale";
	/** When the provider reported these numbers, in whole Unix seconds. */
	capturedAt: number;
	/** `now - capturedAt`, never negative. */
	ageSeconds: number;
	/** Subscription plan as reported (e.g. "plus"), or `null`. */
	plan: string | null;
	windows: Record<WindowKind, QuotaWindow>;
}

export type ToolUsage = AvailableUsage | UnavailableUsage;

/** One window's numbers as read from a source, before normalization. */
export interface RawWindow {
	usedPercent: number;
	resetsAt: number | null;
	/**
	 * When these numbers were current (Unix seconds), if known. Claude's
	 * status line dates them by the session's last reply; only used to merge
	 * two readings of the same window (`mergeClaudeReadings`).
	 */
	asOf?: number;
}

/** A provider-neutral quota reading, the input to {@link toToolUsage}. */
export interface QuotaReading {
	capturedAt: number;
	plan: string | null;
	windows: Partial<Record<WindowKind, RawWindow>>;
}

export interface NormalizeOptions {
	/** Data older than this many seconds is `stale`. Default: 1 hour. */
	staleAfterSeconds?: number;
}

export const DEFAULT_STALE_AFTER_SECONDS = 60 * 60;

/**
 * Readings dated more than this far ahead of `now` are ignored: otherwise one
 * reading written with a wrong clock would beat every real one, and never turn
 * stale, until then.
 */
export const CLOCK_SKEW_TOLERANCE_SECONDS = 5 * 60;

function clampPercent(value: number): number {
	return Math.min(100, Math.max(0, value));
}

export function toQuotaWindow(
	kind: WindowKind,
	raw: RawWindow | undefined,
	stale: boolean,
	now: number,
): QuotaWindow {
	if (raw === undefined) {
		return {
			kind,
			state: "unavailable",
			usedPercent: null,
			leftPercent: null,
			resetsAt: null,
		};
	}
	if (raw.resetsAt !== null && raw.resetsAt <= now) {
		return {
			kind,
			state: "reset",
			usedPercent: 0,
			leftPercent: 100,
			resetsAt: raw.resetsAt,
		};
	}
	const used = clampPercent(raw.usedPercent);
	return {
		kind,
		state: stale ? "stale" : "ok",
		usedPercent: used,
		leftPercent: 100 - used,
		resetsAt: raw.resetsAt,
	};
}

/**
 * Turns a reading (or its absence) into the normalized model at time `now`,
 * in whole Unix seconds (a fractional `now` gives a fractional age).
 */
export function toToolUsage(
	tool: ToolId,
	reading: QuotaReading | UnavailableReason,
	now: number,
	options: NormalizeOptions = {},
): ToolUsage {
	if (typeof reading === "string") {
		return { tool, state: "unavailable", reason: reading };
	}
	const staleAfter = options.staleAfterSeconds ?? DEFAULT_STALE_AFTER_SECONDS;
	// Whole Unix seconds, like Claude's: Codex logs carry milliseconds, which
	// its reader keeps to pick the newest entry. Rounding down keeps the age
	// from going negative.
	const capturedAt = Math.floor(reading.capturedAt);
	const ageSeconds = Math.max(0, now - capturedAt);
	const stale = ageSeconds > staleAfter;
	return {
		tool,
		state: stale ? "stale" : "ok",
		capturedAt,
		ageSeconds,
		plan: reading.plan,
		windows: {
			fiveHour: toQuotaWindow("fiveHour", reading.windows.fiveHour, stale, now),
			weekly: toQuotaWindow("weekly", reading.windows.weekly, stale, now),
		},
	};
}

/**
 * The same usage seen at a later time `now`, with the rules of
 * {@link toToolUsage}: the data age grows, the data turns stale after the
 * threshold, and a window whose reset time has passed becomes `reset`. A UI
 * uses it to keep states current between updates, e.g. while disconnected,
 * so it never shows an old high number after a reset.
 *
 * A window already `reset` stays reset, even when `now` is earlier than the
 * time it was computed at (e.g. a clock set back): its numbers before the
 * reset are gone.
 */
export function usageAt(
	usage: ToolUsage,
	now: number,
	options: NormalizeOptions = {},
): ToolUsage {
	if (usage.state === "unavailable") return usage;
	const raw: Partial<Record<WindowKind, RawWindow>> = {};
	for (const kind of WINDOW_KINDS) {
		const window = usage.windows[kind];
		if (window.state === "unavailable" || window.usedPercent === null) continue;
		raw[kind] = { usedPercent: window.usedPercent, resetsAt: window.resetsAt };
	}
	const next = toToolUsage(
		usage.tool,
		{ capturedAt: usage.capturedAt, plan: usage.plan, windows: raw },
		now,
		options,
	);
	if (next.state === "unavailable") return next;
	for (const kind of WINDOW_KINDS) {
		if (usage.windows[kind].state === "reset") {
			next.windows[kind] = usage.windows[kind];
		}
	}
	return next;
}

export interface Glance {
	/** Lowest remaining percentage across available windows. */
	leftPercent: number;
	/** The window that runs out first. */
	window: WindowKind;
}

/**
 * The window that runs out first: the one with the least left. The UI shows
 * both windows and highlights this one.
 */
export function glance(usage: ToolUsage): Glance | null {
	if (usage.state === "unavailable") return null;
	let best: Glance | null = null;
	for (const kind of WINDOW_KINDS) {
		const left = usage.windows[kind].leftPercent;
		if (left !== null && (best === null || left < best.leftPercent)) {
			best = { leftPercent: left, window: kind };
		}
	}
	return best;
}
