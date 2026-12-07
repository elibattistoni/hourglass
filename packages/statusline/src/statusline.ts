/**
 * Claude Code status-line command: saves the quota numbers from the JSON
 * Claude Code pipes in, then prints a short status line. Replaced the R0.0
 * Python spike's status-line script and writes the same snapshot format.
 */
import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import {
	AS_OF_TOLERANCE_SECONDS,
	mergeClaudeReadings,
	type QuotaReading,
	quotaFromStatusLine,
	readClaudeQuota,
	resetClock,
	serializeClaudeSnapshot,
	shownUsedPercent,
	toToolUsage,
	type WindowKind,
	withoutFutureDates,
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

/** Text for any thrown value; never throws (e.g. an object with no toString). */
function describe(error: unknown): string {
	try {
		return String(error);
	} catch {
		return "unknown error";
	}
}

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

/** The levels Claude Code sends as `effort.level`; anything else is left out. */
const EFFORT_LEVELS: ReadonlySet<string> = new Set([
	"low",
	"medium",
	"high",
	"xhigh",
	"max",
]);

/**
 * The session's effort level, or `""` when it's missing (the model doesn't
 * support effort) or not a known level. Only known levels are printed, so
 * this field can't inject text either.
 */
function effortLevel(payload: unknown): string {
	const effort = (payload as { effort?: unknown } | null)?.effort;
	const level = (effort as { level?: unknown } | null)?.level;
	return typeof level === "string" && EFFORT_LEVELS.has(level) ? level : "";
}

/**
 * E.g. `Opus · high · 5h 24% used, resets 16:45 · 7d 42% used, resets Wed
 * 16:00`: the model and effort level from the payload, the numbers from
 * `quota` (by default the payload's own), rounded up like every UI
 * (`shownUsedPercent`). Reset times are clock times, not countdowns, because
 * the line is redrawn only when Claude Code updates it; one that is unknown
 * or has passed is left out (`resetClock`).
 */
export function formatStatusLine(
	payload: unknown,
	now: number,
	quota: QuotaReading | null = quotaFromStatusLine(payload, now),
): string {
	const parts: string[] = [];
	const name = modelName(payload);
	if (name !== "") parts.push(name);
	const effort = effortLevel(payload);
	if (effort !== "") parts.push(effort);
	const usage = toToolUsage("claude", quota ?? "no-quota-data", now);
	if (usage.state !== "unavailable") {
		for (const [label, kind] of LABELS) {
			const limit = usage.windows[kind];
			if (limit.usedPercent === null) continue;
			const used = `${label} ${shownUsedPercent(limit.usedPercent)}% used`;
			const reset = resetClock(limit.resetsAt, now);
			parts.push(reset === null ? used : `${used}, resets ${reset}`);
		}
	}
	return parts.join(" · ");
}

/**
 * How long the status line waits for the transcript lookup before going on
 * with an undated reading. It bounds the wait, not the process: a lookup that
 * never finishes (a file system that stopped responding) still holds the
 * process at exit, as the snapshot write on the same disk would anyway.
 */
export const LOOKUP_DEADLINE_MS = 250;

export interface LastReplyOptions {
	/** Reads a file's metadata. Default: `fs.stat`; tests swap it. */
	stat?: (path: string) => Promise<{ isFile(): boolean; mtimeMs: number }>;
	/** Default: {@link LOOKUP_DEADLINE_MS}. */
	deadlineMs?: number;
}

/**
 * When the session last got a reply, i.e. when its quota numbers were
 * current: the last-modified time of its transcript (`transcript_path`), in
 * fractional seconds, so two writes in the same second still order. An idle
 * session's transcript is old, so its replayed numbers lose to fresher ones.
 *
 * `null` when unknown: no usable path, not a file, dated more than
 * {@link AS_OF_TOLERANCE_SECONDS} after `now` (a clock problem; clamping it to
 * `now` would make every replay look newer), or no answer within
 * {@link LOOKUP_DEADLINE_MS}. Never throws, and never reports the path (it
 * holds the project's name).
 */
export async function lastReplyTime(
	payload: unknown,
	now: number,
	options: LastReplyOptions = {},
): Promise<number | null> {
	const path = (payload as { transcript_path?: unknown } | null)
		?.transcript_path;
	if (typeof path !== "string" || !isAbsolute(path)) return null;
	const lookup = (options.stat ?? stat)(path).then(
		(info) => {
			if (!info.isFile()) return null;
			const time = info.mtimeMs / 1000;
			return time > now + AS_OF_TOLERANCE_SECONDS ? null : time;
		},
		() => null,
	);
	let timer: ReturnType<typeof setTimeout> | undefined;
	const deadline = new Promise<null>((resolve) => {
		timer = setTimeout(
			() => resolve(null),
			options.deadlineMs ?? LOOKUP_DEADLINE_MS,
		);
	});
	try {
		return await Promise.race([lookup, deadline]);
	} finally {
		clearTimeout(timer);
	}
}

/** Handles one status-line update at time `now` (Unix seconds). */
export async function runStatusLine(
	input: string,
	snapshotDir: string,
	now: number,
): Promise<StatusLineResult> {
	const payload = parsePayload(input);
	// No numbers (e.g. before the first reply): nothing to date, so the
	// transcript isn't looked up.
	if (quotaFromStatusLine(payload, now) === null) {
		return { line: formatStatusLine(payload, now, null), saveError: null };
	}
	const asOf = await lastReplyTime(payload, now);
	const quota = quotaFromStatusLine(payload, now, asOf);
	if (quota === null) {
		return { line: formatStatusLine(payload, now, null), saveError: null };
	}
	// Show the merged numbers, so the line matches the snapshot (e.g. a window
	// dropped after its reset shows as 0% used). If reading the snapshot
	// fails, show the payload's own.
	let shown = quota;
	try {
		const previous = await readClaudeQuota(nodeFiles, snapshotDir, now);
		// A saved date ahead of the clock (e.g. set back since) can't order
		// readings: those windows count as undated.
		shown = mergeClaudeReadings(
			quota,
			typeof previous === "string" ? null : withoutFutureDates(previous, now),
		);
		await writeSnapshot(snapshotDir, serializeClaudeSnapshot(shown));
		return { line: formatStatusLine(payload, now, shown), saveError: null };
	} catch (error) {
		return {
			line: formatStatusLine(payload, now, shown),
			saveError: error instanceof Error ? error : new Error(describe(error)),
		};
	}
}

export interface StatusLineOutput {
	stdout: string;
	stderr: string;
}

/**
 * The whole command: never rejects, always has a line to print, so the
 * status line is never blanked by an error (Claude Code shows nothing on a
 * non-zero exit).
 */
export async function statusLineMain(
	readInput: () => Promise<string>,
	snapshotDir: string,
	now: number,
): Promise<StatusLineOutput> {
	try {
		const { line, saveError } = await runStatusLine(
			await readInput(),
			snapshotDir,
			now,
		);
		return {
			stdout: `${line}\n`,
			stderr:
				saveError === null
					? ""
					: `ai-usage-monitor: snapshot not saved: ${saveError.message}\n`,
		};
	} catch (error) {
		const message = error instanceof Error ? error.message : describe(error);
		return { stdout: "\n", stderr: `ai-usage-monitor: ${message}\n` };
	}
}
