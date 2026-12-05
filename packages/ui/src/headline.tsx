/**
 * The glance view's title answers "can I keep working, and until when?": one
 * sentence about the most urgent limit, and a line with its numbers and the
 * next one. See docs/ui-design.md, "Glance view".
 */
import {
	type QuotaWindow,
	type ToolId,
	type ToolUsage,
	WINDOW_KINDS,
	type WindowKind,
} from "@ai-usage-monitor/core";
import type { Connection } from "./connection";
import { APP_TITLE, TOOL_IDS, TOOL_NAME } from "./copy";
import { type Level, resetText, windowDisplay } from "./format";

/** A limit at a level: Low remaining, Almost out or Limit reached. */
export interface UrgentLimit {
	tool: ToolId;
	kind: WindowKind;
	window: QuotaWindow;
	level: Exclude<Level, "ok">;
	/** The percentage used as shown. */
	shown: number;
}

/**
 * Every limit at a level, in page order: Claude Code then Codex, 5-hour then
 * weekly. The tab title lists them in this order.
 */
export function limitsAtLevel(
	tools: Record<ToolId, ToolUsage> | null,
): UrgentLimit[] {
	const found: UrgentLimit[] = [];
	for (const tool of TOOL_IDS) {
		const usage = tools?.[tool];
		if (usage === undefined || usage.state === "unavailable") continue;
		for (const kind of WINDOW_KINDS) {
			const window = usage.windows[kind];
			const { shown, level } = windowDisplay(window);
			if (shown === null || level === "ok") continue;
			found.push({ tool, kind, window, level, shown });
		}
	}
	return found;
}

const RANK: Record<UrgentLimit["level"], number> = {
	out: 0,
	critical: 1,
	low: 2,
};

/**
 * The same limits, most urgent first: Limit reached, then Almost out, then
 * Low remaining; within a level the one with the least left. Ties keep page
 * order (the sort is stable).
 */
export function urgentLimits(
	tools: Record<ToolId, ToolUsage> | null,
): UrgentLimit[] {
	return limitsAtLevel(tools).sort(
		(a, b) => RANK[a.level] - RANK[b.level] || b.shown - a.shown,
	);
}

/** `5-hour`, `weekly`: the limit's name inside a sentence. */
const LIMIT_IN_SENTENCE: Record<WindowKind, string> = {
	fiveHour: "5-hour",
	weekly: "weekly",
};

/** `Codex’s 5-hour limit` */
const limitName = (l: UrgentLimit) =>
	`${TOOL_NAME[l.tool]}’s ${LIMIT_IN_SENTENCE[l.kind]} limit`;

/** `resets in 47m`, `resets Wed 16:00`, `reset time unknown`. */
function resetPhrase(l: UrgentLimit, now: number): string {
	const { lead, time } = resetText(l.window.resetsAt, now);
	return time === null ? lead : `${lead}${time}`;
}

/** `Claude Code’s weekly limit is almost out.` */
function titleOf(l: UrgentLimit): string {
	switch (l.level) {
		case "out":
			return `${TOOL_NAME[l.tool]} has reached its ${LIMIT_IN_SENTENCE[l.kind]} limit.`;
		case "critical":
			return `${limitName(l)} is almost out.`;
		case "low":
			return `${limitName(l)} is running low.`;
	}
}

/**
 * `9% left, resets Wed 16:00.`; at the limit, `It resets in 47m.` (or
 * `Reset time unknown.`).
 */
function numbersOf(l: UrgentLimit, now: number): string {
	if (l.level !== "out")
		return `${100 - l.shown}% left, ${resetPhrase(l, now)}.`;
	const { time } = resetText(l.window.resetsAt, now);
	return time === null ? "Reset time unknown." : `It ${resetPhrase(l, now)}.`;
}

const TOO: Record<UrgentLimit["level"], string> = {
	out: "reached",
	critical: "almost out",
	low: "low",
};

/** `Codex’s 5-hour limit is low too: 18% left, resets in 47m.` */
function alsoOf(l: UrgentLimit, now: number): string {
	return `${limitName(l)} is ${TOO[l.level]} too: ${100 - l.shown}% left, ${resetPhrase(l, now)}.`;
}

export interface Headline {
	/** The `h1`. */
	title: string;
	/** The line below it, or `null` when there is none. */
	line: string | null;
}

/**
 * - Connecting, disconnected (the numbers may be old) or no number at all:
 *   `Usage limits`.
 * - No limit at a level: `Room on every limit.`
 * - Else the most urgent limit, its numbers, the next one, and how many more.
 */
export function headline(
	tools: Record<ToolId, ToolUsage> | null,
	connection: Connection,
	now: number,
): Headline {
	const plain = { title: APP_TITLE, line: null };
	if (connection.state !== "live" || tools === null) return plain;
	const anyNumber = TOOL_IDS.some((tool) => {
		const usage = tools[tool];
		return (
			usage.state !== "unavailable" &&
			WINDOW_KINDS.some(
				(kind) => windowDisplay(usage.windows[kind]).shown !== null,
			)
		);
	});
	if (!anyNumber) return plain;
	const [first, second, ...rest] = urgentLimits(tools);
	if (first === undefined) return { title: "Room on every limit.", line: null };
	const parts = [numbersOf(first, now)];
	if (second !== undefined) parts.push(alsoOf(second, now));
	if (rest.length === 1) parts.push("1 more limit needs attention.");
	if (rest.length > 1) parts.push(`${rest.length} more limits need attention.`);
	return { title: titleOf(first), line: parts.join(" ") };
}

/**
 * Tells screen readers when the title's sentence changes, e.g. a limit
 * turning `Almost out`. Present from the first render in both views, like the
 * connection's region, so switching views doesn't announce anything. It
 * holds only the sentence: the line below has a countdown, which would be
 * re-announced as it ticks. Empty while the title is just `Usage limits`;
 * the connection's own region speaks then.
 */
export function HeadlineAnnouncer({ headline }: { headline: Headline }) {
	return (
		<div className="sr-only" aria-live="polite">
			{headline.title === APP_TITLE ? "" : headline.title}
		</div>
	);
}
