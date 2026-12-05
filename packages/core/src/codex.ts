/**
 * Codex quota from its session logs: `$CODEX_HOME/sessions/**\/*.jsonl`, plus
 * `$CODEX_HOME/archived_sessions` where `codex archive` moves them.
 *
 * Each `token_count` event carries `payload.rate_limits` with a `primary`
 * (usually 300 min) and a `secondary` (usually 10080 min) window. Some plans
 * send one window only, e.g. the weekly one as `primary` (codex-cli 0.174.0),
 * so the window is read from `window_minutes`. The format is undocumented
 * (verified with codex-cli 0.172.0), so every field is checked and anything
 * unexpected is skipped. Only numbers, timestamps and the plan name are
 * extracted: the logs also hold prompts and code, which are never kept.
 */
import {
	isFiniteNumber,
	isObject,
	isTimestamp,
	type Json,
	trimSlash,
} from "./guards.js";
import { type LogSource, LogTail } from "./log-tail.js";
import {
	CLOCK_SKEW_TOLERANCE_SECONDS,
	type NormalizeOptions,
	type QuotaReading,
	type RawWindow,
	type ToolUsage,
	toToolUsage,
	type UnavailableReason,
	type WindowKind,
} from "./model.js";
import { codexLogDirs } from "./token-logs.js";

/** `$CODEX_HOME` if set, else `~/.codex`. */
export function codexHomeFrom(
	env: Readonly<Record<string, string | undefined>>,
	homeDir: string,
): string {
	const fromEnv = env.CODEX_HOME;
	return fromEnv !== undefined && fromEnv !== ""
		? fromEnv
		: `${trimSlash(homeDir)}/.codex`;
}

const WINDOW_BY_MINUTES: Readonly<Record<number, WindowKind>> = {
	300: "fiveHour",
	10080: "weekly",
};

/** A plan name is shown to the user, so accept only a short identifier. */
const PLAN_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;

/**
 * Which window a raw entry describes: by `window_minutes` when present
 * (robust if Codex reorders them), else by position.
 */
function windowKind(raw: Json, byPosition: WindowKind): WindowKind | null {
	const minutes = raw.window_minutes;
	if (minutes === undefined || minutes === null) return byPosition;
	if (!isFiniteNumber(minutes)) return null;
	return WINDOW_BY_MINUTES[minutes] ?? null;
}

function rawWindow(raw: Json): RawWindow | null {
	if (!isFiniteNumber(raw.used_percent)) return null;
	return {
		usedPercent: raw.used_percent,
		resetsAt: isTimestamp(raw.resets_at) ? raw.resets_at : null,
	};
}

/**
 * Parses one log line. Returns a reading for a `token_count` event with at
 * least one usable window and a valid timestamp, otherwise `null`.
 */
export function parseCodexQuotaLine(line: string): QuotaReading | null {
	// Cheap filter first: most lines are conversation content and are never parsed.
	if (!line.includes('"token_count"') || !line.includes('"rate_limits"')) {
		return null;
	}
	let event: unknown;
	try {
		event = JSON.parse(line);
	} catch {
		return null;
	}
	if (!isObject(event) || event.type !== "event_msg") return null;
	const payload = event.payload;
	if (!isObject(payload) || payload.type !== "token_count") return null;
	const limits = payload.rate_limits;
	if (!isObject(limits)) return null;
	// Other limit ids (if Codex adds any) would describe other quotas: don't mix them in.
	if (limits.limit_id !== undefined && limits.limit_id !== null) {
		if (limits.limit_id !== "codex") return null;
	}

	if (typeof event.timestamp !== "string") return null;
	const millis = Date.parse(event.timestamp);
	if (!Number.isFinite(millis)) return null;

	const windows: Partial<Record<WindowKind, RawWindow>> = {};
	const positions: [string, WindowKind][] = [
		["primary", "fiveHour"],
		["secondary", "weekly"],
	];
	for (const [key, byPosition] of positions) {
		const raw = limits[key];
		if (!isObject(raw)) continue;
		const kind = windowKind(raw, byPosition);
		const value = rawWindow(raw);
		if (kind !== null && value !== null && windows[kind] === undefined) {
			windows[kind] = value;
		}
	}
	if (windows.fiveHour === undefined && windows.weekly === undefined) {
		return null;
	}

	const plan =
		typeof limits.plan_type === "string" && PLAN_PATTERN.test(limits.plan_type)
			? limits.plan_type
			: null;
	return { capturedAt: millis / 1000, plan, windows };
}

/** What one log has said so far, for a cutoff time. */
interface QuotaLogState {
	/** The newest reading dated at or before the cutoff. */
	latest: QuotaReading | null;
	/** Some reading was dated after the cutoff and left out. */
	ahead: boolean;
}

function foldReadings(
	text: string,
	notAfter: number,
	state: QuotaLogState,
): void {
	for (const line of text.split("\n")) {
		const reading = parseCodexQuotaLine(line);
		if (reading === null) continue;
		if (reading.capturedAt > notAfter) {
			state.ahead = true;
		} else if (
			state.latest === null ||
			reading.capturedAt > state.latest.capturedAt
		) {
			state.latest = reading;
		}
	}
}

/**
 * The newest reading in one log's text, by the entries' own timestamps,
 * ignoring entries dated after `notAfter` (Unix seconds).
 */
export function latestInLog(
	text: string,
	notAfter = Number.POSITIVE_INFINITY,
): QuotaReading | null {
	const state: QuotaLogState = { latest: null, ahead: false };
	foldReadings(text, notAfter, state);
	return state.latest;
}

/**
 * Reads the newest quota reading across all session logs, active and
 * archived, keeping each log's newest reading between calls: an unchanged log
 * is not read again, and a grown one only from where the last call stopped
 * (see {@link LogTail}). Create it once and reuse it.
 */
export class CodexQuotaReader {
	private readonly tail: LogTail<QuotaLogState>;

	constructor(files: LogSource) {
		// An unreadable log is left out: the others still give the newest reading.
		this.tail = new LogTail(
			files,
			() => ({ latest: null, ahead: false }),
			"skip",
		);
	}

	/**
	 * The newest reading at time `now` (Unix seconds). Entries are compared
	 * by their own timestamps, never by file modification time: with two
	 * sessions open, the most recently written file can hold the older
	 * numbers. Entries dated more than {@link CLOCK_SKEW_TOLERANCE_SECONDS}
	 * after `now` are ignored.
	 */
	read(
		codexHome: string,
		now: number,
	): Promise<QuotaReading | UnavailableReason> {
		const notAfter = now + CLOCK_SKEW_TOLERANCE_SECONDS;
		return this.tail.update(
			codexLogDirs(codexHome),
			{
				parse: (text, state) => foldReadings(text, notAfter, state),
				// A log's state holds only its newest reading for the cutoff it was
				// read with. If a reading was too new then, it may count now; if the
				// clock went back, the kept one may be too new now and an older one
				// should count. Either way: read that log again from the start.
				restart: (state) =>
					state.ahead ||
					(state.latest !== null && state.latest.capturedAt > notAfter),
			},
			({ states, listed }) => {
				if (listed === 0) return "no-source";
				let latest: QuotaReading | null = null;
				for (const { latest: reading } of states) {
					if (
						reading !== null &&
						(latest === null || reading.capturedAt > latest.capturedAt)
					) {
						latest = reading;
					}
				}
				// A copy: the kept reading must not change if the caller changes the result.
				return latest === null ? "no-quota-data" : structuredClone(latest);
			},
		);
	}
}

/** Codex usage in the normalized model at time `now` (Unix seconds). */
export async function readCodexUsage(
	reader: CodexQuotaReader,
	codexHome: string,
	now: number,
	options: NormalizeOptions = {},
): Promise<ToolUsage> {
	return toToolUsage("codex", await reader.read(codexHome, now), now, options);
}
