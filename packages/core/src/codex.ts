/**
 * Codex quota from its session logs: `$CODEX_HOME/sessions/**\/*.jsonl`.
 *
 * Each `token_count` event carries `payload.rate_limits` with a `primary`
 * (300 min) and a `secondary` (10080 min) window. The format is undocumented
 * (verified with codex-cli 0.172.0), so every field is checked and anything
 * unexpected is skipped. Only numbers, timestamps and the plan name are
 * extracted: the logs also hold prompts and code, which are never kept.
 */
import type { FileSource } from "./files.js";
import {
	type NormalizeOptions,
	type QuotaReading,
	type RawWindow,
	type ToolUsage,
	toToolUsage,
	type UnavailableReason,
	type WindowKind,
} from "./model.js";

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

function trimSlash(path: string): string {
	return path.length > 1 ? path.replace(/\/+$/, "") : path;
}

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value);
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
		resetsAt: isFiniteNumber(raw.resets_at) ? raw.resets_at : null,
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

/** The newest reading in one log's text, by the entries' own timestamps. */
export function latestInLog(text: string): QuotaReading | null {
	let latest: QuotaReading | null = null;
	for (const line of text.split("\n")) {
		const reading = parseCodexQuotaLine(line);
		if (
			reading !== null &&
			(latest === null || reading.capturedAt > latest.capturedAt)
		) {
			latest = reading;
		}
	}
	return latest;
}

/**
 * The newest quota reading across all session logs. Entries are compared by
 * their own timestamps, never by file modification time: with two sessions
 * open, the most recently written file can hold the older numbers.
 */
export async function readLatestCodexQuota(
	files: FileSource,
	codexHome: string,
): Promise<QuotaReading | UnavailableReason> {
	const paths = (await files.listFiles(`${trimSlash(codexHome)}/sessions`))
		.filter((path) => path.endsWith(".jsonl"))
		.sort();
	if (paths.length === 0) return "no-source";

	let latest: QuotaReading | null = null;
	for (const path of paths) {
		let text: string;
		try {
			text = await files.readText(path);
		} catch {
			continue; // e.g. deleted between listing and reading
		}
		const reading = latestInLog(text);
		if (
			reading !== null &&
			(latest === null || reading.capturedAt > latest.capturedAt)
		) {
			latest = reading;
		}
	}
	return latest ?? "no-quota-data";
}

/** Codex usage in the normalized model at time `now` (Unix seconds). */
export async function readCodexUsage(
	files: FileSource,
	codexHome: string,
	now: number,
	options: NormalizeOptions = {},
): Promise<ToolUsage> {
	return toToolUsage(
		"codex",
		await readLatestCodexQuota(files, codexHome),
		now,
		options,
	);
}
