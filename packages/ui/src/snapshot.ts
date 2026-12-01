/**
 * The data the views show, and a checked parser for the server's `usage`
 * messages (`/api/events`).
 */
import {
	type QuotaWindow,
	type ToolId,
	type ToolUsage,
	WINDOW_KINDS,
	type WindowKind,
} from "@ai-usage-monitor/core";

/** Both tools' usage, as of `generatedAt` (Unix seconds). */
export interface UsageSnapshot {
	generatedAt: number;
	tools: Record<ToolId, ToolUsage>;
}

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json =>
	typeof v === "object" && v !== null && !Array.isArray(v);
const isNumber = (v: unknown): v is number =>
	typeof v === "number" && Number.isFinite(v);
const isNumberOrNull = (v: unknown): v is number | null =>
	v === null || isNumber(v);

const WINDOW_STATES = new Set(["ok", "stale", "reset", "unavailable"]);

function parseWindow(value: unknown, kind: WindowKind): QuotaWindow | null {
	if (!isObject(value)) return null;
	const { state, usedPercent, leftPercent, resetsAt } = value;
	if (typeof state !== "string" || !WINDOW_STATES.has(state)) return null;
	if (
		!isNumberOrNull(usedPercent) ||
		!isNumberOrNull(leftPercent) ||
		!isNumberOrNull(resetsAt)
	) {
		return null;
	}
	if (state !== "unavailable" && (usedPercent === null || leftPercent === null))
		return null;
	return {
		kind,
		state: state as QuotaWindow["state"],
		usedPercent,
		leftPercent,
		resetsAt,
	};
}

function parseUsage(value: unknown, tool: ToolId): ToolUsage | null {
	if (!isObject(value)) return null;
	if (value.state === "unavailable") {
		const reason = value.reason;
		if (reason !== "no-source" && reason !== "no-quota-data") return null;
		return { tool, state: "unavailable", reason };
	}
	if (value.state !== "ok" && value.state !== "stale") return null;
	const { capturedAt, ageSeconds, plan, windows } = value;
	if (!isNumber(capturedAt) || !isNumber(ageSeconds)) return null;
	if (plan !== null && typeof plan !== "string") return null;
	if (!isObject(windows)) return null;
	const parsed: Partial<Record<WindowKind, QuotaWindow>> = {};
	for (const kind of WINDOW_KINDS) {
		const window = parseWindow(windows[kind], kind);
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

/**
 * Parses one `usage` message. Returns `null` for anything that isn't a
 * complete, well-formed snapshot, so a bad message never replaces good data.
 * Only the fields the views use are kept (the server's `glance` is dropped).
 */
export function parseUsageMessage(data: string): UsageSnapshot | null {
	let json: unknown;
	try {
		json = JSON.parse(data);
	} catch {
		return null;
	}
	if (!isObject(json) || !isNumber(json.generatedAt) || !isObject(json.tools))
		return null;
	const claude = isObject(json.tools.claude)
		? parseUsage(json.tools.claude.usage, "claude")
		: null;
	const codex = isObject(json.tools.codex)
		? parseUsage(json.tools.codex.usage, "codex")
		: null;
	if (claude === null || codex === null) return null;
	return { generatedAt: json.generatedAt, tools: { claude, codex } };
}
