/**
 * Claude Code status-line command: saves the quota numbers from the JSON
 * Claude Code pipes in, then prints a short status line. Replaces
 * `spike/claude_statusline.py` and writes the same snapshot format.
 */
import {
	carryOverResetWindows,
	quotaFromStatusLine,
	readClaudeQuota,
	serializeClaudeSnapshot,
	toToolUsage,
	type WindowKind,
} from "@ai-usage-monitor/core";
import { nodeFiles } from "@ai-usage-monitor/core/node";
import { writeSnapshot } from "./snapshot.js";

export interface StatusLineResult {
	/** What to print. */
	line: string;
	/** Why the snapshot wasn't saved, or `null` (also when there was nothing to save). */
	saveError: Error | null;
}

const LABELS: readonly [string, WindowKind][] = [
	["5h", "fiveHour"],
	["7d", "weekly"],
];

const MAX_MODEL_NAME = 40;

function parsePayload(input: string): unknown {
	try {
		return JSON.parse(input);
	} catch {
		return null;
	}
}

/**
 * The model's display name, without control or formatting characters, so it
 * can't inject terminal escape sequences or reorder the text.
 */
function modelName(payload: unknown): string {
	const model = (payload as { model?: unknown } | null)?.model;
	const name = (model as { display_name?: unknown } | null)?.display_name;
	if (typeof name !== "string") return "";
	return name
		.replace(/[\p{Cc}\p{Cf}]/gu, "")
		.trim()
		.slice(0, MAX_MODEL_NAME);
}

/** E.g. `Opus · 5h 76% left · 7d 59% left`. */
export function formatStatusLine(payload: unknown, now: number): string {
	const parts: string[] = [];
	const name = modelName(payload);
	if (name !== "") parts.push(name);
	const usage = toToolUsage(
		"claude",
		quotaFromStatusLine(payload, now) ?? "no-quota-data",
		now,
	);
	if (usage.state !== "unavailable") {
		for (const [label, kind] of LABELS) {
			const left = usage.windows[kind].leftPercent;
			if (left !== null) parts.push(`${label} ${Math.round(left)}% left`);
		}
	}
	return parts.join(" · ");
}

/** Handles one status-line update at time `now` (Unix seconds). */
export async function runStatusLine(
	input: string,
	snapshotDir: string,
	now: number,
): Promise<StatusLineResult> {
	const payload = parsePayload(input);
	const line = formatStatusLine(payload, now);
	const quota = quotaFromStatusLine(payload, now);
	if (quota === null) return { line, saveError: null };
	try {
		const previous = await readClaudeQuota(nodeFiles, snapshotDir, now);
		const merged = carryOverResetWindows(
			quota,
			typeof previous === "string" ? null : previous,
		);
		await writeSnapshot(snapshotDir, serializeClaudeSnapshot(merged));
		return { line, saveError: null };
	} catch (error) {
		return {
			line,
			saveError: error instanceof Error ? error : new Error(String(error)),
		};
	}
}
