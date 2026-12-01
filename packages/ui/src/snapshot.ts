/**
 * The data the views show, and a checked parser for the server's `usage`
 * messages (`/api/events`).
 */
import {
	countedTokens,
	isModelName,
	isTimestamp,
	type QuotaWindow,
	type TokenCounts,
	type ToolId,
	type ToolUsage,
	WINDOW_KINDS,
	type WindowKind,
} from "@ai-usage-monitor/core";
import type { TokenRow } from "./detail";

/** Both tools' usage, as of `generatedAt` (Unix seconds). */
export interface UsageSnapshot {
	generatedAt: number;
	tools: Record<ToolId, ToolUsage>;
	/**
	 * Tokens by model per tool, as the table shows them. A tool is missing
	 * when the server sent no usable counts for it.
	 */
	tokens?: Partial<Record<ToolId, TokenRow[]>>;
}

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json =>
	typeof v === "object" && v !== null && !Array.isArray(v);
const isNumber = (v: unknown): v is number =>
	typeof v === "number" && Number.isFinite(v);
const isPercent = (v: unknown): v is number =>
	isNumber(v) && v >= 0 && v <= 100;

/**
 * The model's rules for a window (packages/core `toQuotaWindow`), so a
 * malformed message can't show a false reset or a wrong number:
 * - reset times are `null` or a time a `Date` can hold;
 * - `unavailable` has no numbers;
 * - `reset` is 0% used, 100% left, with a reset time at or before `now`
 *   (when the server made the message), and every other window's reset time
 *   is after it: so a reset can't show early, nor an old number after one;
 * - otherwise used is 0–100 and left is 100 − used;
 * - `stale` only in stale data, `ok` only in fresh data.
 */
function parseWindow(
	value: unknown,
	kind: WindowKind,
	toolState: "ok" | "stale",
	now: number,
): QuotaWindow | null {
	if (!isObject(value)) return null;
	const { state, usedPercent, leftPercent, resetsAt } = value;
	if (resetsAt !== null && !isTimestamp(resetsAt)) return null;
	switch (state) {
		case "unavailable":
			if (usedPercent !== null || leftPercent !== null || resetsAt !== null) {
				return null;
			}
			return {
				kind,
				state,
				usedPercent: null,
				leftPercent: null,
				resetsAt: null,
			};
		case "reset":
			if (usedPercent !== 0 || leftPercent !== 100) return null;
			if (resetsAt === null || resetsAt > now) return null;
			return { kind, state, usedPercent: 0, leftPercent: 100, resetsAt };
		case "ok":
		case "stale": {
			if (state !== toolState) return null;
			if (resetsAt !== null && resetsAt <= now) return null;
			if (!isPercent(usedPercent) || !isNumber(leftPercent)) return null;
			// Core computes left as 100 − used; allow only rounding error.
			if (Math.abs(leftPercent - (100 - usedPercent)) > 1e-9) return null;
			return { kind, state, usedPercent, leftPercent, resetsAt };
		}
		default:
			return null;
	}
}

function parseUsage(
	value: unknown,
	tool: ToolId,
	now: number,
): ToolUsage | null {
	if (!isObject(value)) return null;
	if (value.state === "unavailable") {
		const reason = value.reason;
		if (reason !== "no-source" && reason !== "no-quota-data") return null;
		return { tool, state: "unavailable", reason };
	}
	if (value.state !== "ok" && value.state !== "stale") return null;
	const { capturedAt, ageSeconds, plan, windows } = value;
	if (!isTimestamp(capturedAt) || !isNumber(ageSeconds) || ageSeconds < 0) {
		return null;
	}
	if (plan !== null && typeof plan !== "string") return null;
	if (!isObject(windows)) return null;
	const parsed: Partial<Record<WindowKind, QuotaWindow>> = {};
	for (const kind of WINDOW_KINDS) {
		const window = parseWindow(windows[kind], kind, value.state, now);
		if (window === null) return null;
		parsed[kind] = window;
	}
	return {
		tool,
		state: value.state,
		capturedAt,
		ageSeconds,
		plan,
		windows: parsed as Record<WindowKind, QuotaWindow>,
	};
}

const COUNT_KEYS = ["input", "output", "cacheWrite", "cacheRead"] as const;

/** More models than any real week: the table would be unreadable anyway. */
export const MAX_TOKEN_ROWS = 100;

/**
 * The most one count may be: low enough that a row's sum and the table's
 * total stay exact integers (100 rows × 3 counts × 1e13 < 2^53).
 */
export const MAX_TOKEN_COUNT = 1e13;

function parseCounts(value: unknown): TokenCounts | null {
	if (!isObject(value)) return null;
	for (const key of COUNT_KEYS) {
		const n = value[key];
		if (!Number.isInteger(n) || (n as number) < 0) return null;
		if ((n as number) > MAX_TOKEN_COUNT) return null;
	}
	return value as unknown as TokenCounts;
}

/**
 * A tool's tokens by model as table rows, or `undefined` unless every row is
 * well formed: at most {@link MAX_TOKEN_ROWS} rows, a model name that can be
 * shown, appearing once, and counts up to {@link MAX_TOKEN_COUNT} where today
 * is part of the week.
 */
function parseTokens(value: unknown): TokenRow[] | undefined {
	if (!Array.isArray(value) || value.length > MAX_TOKEN_ROWS) return undefined;
	const rows: TokenRow[] = [];
	const models = new Set<string>();
	for (const item of value) {
		if (!isObject(item) || !isModelName(item.model)) return undefined;
		if (models.has(item.model)) return undefined;
		const today = parseCounts(item.today);
		const week = parseCounts(item.week);
		if (today === null || week === null) return undefined;
		if (COUNT_KEYS.some((key) => today[key] > week[key])) return undefined;
		models.add(item.model);
		rows.push({
			model: item.model,
			today: countedTokens(today),
			week: countedTokens(week),
		});
	}
	return rows;
}

/**
 * Parses one `usage` message. Returns `null` for anything that isn't a
 * complete, well-formed snapshot, so a bad message never replaces good data.
 * Only the fields the views use are kept (the server's `glance` is dropped,
 * and token counts are reduced to the number the table shows).
 */
export function parseUsageMessage(data: string): UsageSnapshot | null {
	let json: unknown;
	try {
		json = JSON.parse(data);
	} catch {
		return null;
	}
	if (
		!isObject(json) ||
		!isTimestamp(json.generatedAt) ||
		!isObject(json.tools)
	)
		return null;
	const claude = isObject(json.tools.claude)
		? parseUsage(json.tools.claude.usage, "claude", json.generatedAt)
		: null;
	const codex = isObject(json.tools.codex)
		? parseUsage(json.tools.codex.usage, "codex", json.generatedAt)
		: null;
	if (claude === null || codex === null) return null;
	const snapshot: UsageSnapshot = {
		generatedAt: json.generatedAt,
		tools: { claude, codex },
	};
	// Bad token counts only hide the token table, never the quota.
	const tokens: Partial<Record<ToolId, TokenRow[]>> = {};
	for (const tool of ["claude", "codex"] as const) {
		const view = json.tools[tool];
		const rows = isObject(view) ? parseTokens(view.tokens) : undefined;
		if (rows !== undefined) tokens[tool] = rows;
	}
	if (Object.keys(tokens).length > 0) snapshot.tokens = tokens;
	return snapshot;
}
