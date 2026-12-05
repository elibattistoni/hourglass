/**
 * One limit as a row: label, % used, a bar with its pace mark, % left and the
 * reset time.
 */
import {
	isTimestamp,
	type QuotaWindow,
	type ToolUsage,
	WINDOW_KINDS,
} from "@ai-usage-monitor/core";
import { LIMIT_LABEL } from "./copy";
import {
	calendarTime,
	duration,
	exactTime,
	resetText,
	timePassedPercent,
	windowDisplay,
} from "./format";
import { Tip } from "./Tip";

/** Class names that set a limit's colours (see styles.css). */
export function limitClasses(window: QuotaWindow, level: string): string {
	const classes = [`k-${window.kind}`, `lvl-${level}`, `st-${window.state}`];
	if (window.state === "stale") classes.push("is-stale");
	return classes.join(" ");
}

const capitalize = (text: string) =>
	text.charAt(0).toUpperCase() + text.slice(1);

/**
 * `Resets in 2h 14m`, `Resets Wed 16:00`, `Reset at 12:40`, with the exact
 * time in a tooltip (hover and keyboard focus).
 */
export function ResetTime({
	resetsAt,
	now,
	className,
}: {
	resetsAt: number | null;
	now: number;
	className: string;
}) {
	const { lead, time } = resetText(resetsAt, now);
	const text = capitalize(time === null ? lead : `${lead}${time}`);
	if (!isTimestamp(resetsAt)) return <span className={className}>{text}</span>;
	return (
		<Tip className={className} tip={exactTime(resetsAt)}>
			{text}
		</Tip>
	);
}

/**
 * The detail view's reset, with the exact date printed (for touch screens):
 * `Resets in 1h 25m (today, 14:40)`, `Reset today, 12:40. New numbers…`.
 */
function exactReset(window: QuotaWindow, now: number): string {
	const { resetsAt } = window;
	if (!isTimestamp(resetsAt)) return "Reset time unknown";
	const when = calendarTime(resetsAt, now);
	if (window.state === "reset" || resetsAt <= now) {
		return `Reset ${when}. New numbers come with the next reply.`;
	}
	return `Resets in ${duration(resetsAt - now)} (${when})`;
}

/** The level word (`Low remaining`, `Almost out`, `Limit reached`) or `Reset`. */
export function Badge({ window, text }: { window: QuotaWindow; text: string }) {
	return (
		<span className={window.state === "reset" ? "badge badge-reset" : "badge"}>
			{text}
		</span>
	);
}

/**
 * A bar filled with the percentage used, on a track of the same length for
 * every limit, and the pace mark at the share of the window's time that has
 * passed. Decorative: the text carries the values (the mark's in screen-reader
 * text, see `LimitRow`). A limit without data gets an outlined track, no
 * fill and no mark.
 */
function Bar({ shown, pace }: { shown: number | null; pace: number | null }) {
	return (
		<div className={shown === null ? "bar bar-none" : "bar"} aria-hidden="true">
			{shown !== null && shown > 0 && (
				<span className="fill" style={{ width: `${shown}%` }} />
			)}
			{pace !== null && <span className="pace" style={{ left: `${pace}%` }} />}
		</div>
	);
}

/** Whether any of these tools' rows shows a pace mark. */
export function showsPace(tools: readonly ToolUsage[], now: number): boolean {
	return tools.some(
		(usage) =>
			usage.state !== "unavailable" &&
			WINDOW_KINDS.some(
				(kind) => timePassedPercent(usage.windows[kind], now) !== null,
			),
	);
}

/** What the mark means, once under the cards or the detail view's limits. */
export function PaceNote() {
	return (
		<p className="pace-note">
			<span className="pace-key" aria-hidden="true" />
			The mark shows how much of the window’s time has passed. A bar past its
			mark is using the limit faster than time is passing.
		</p>
	);
}

/**
 * One limit:
 *
 *     5-hour limit  [Low remaining]        78% used
 *     ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
 *     22% left                     Resets in 1h 25m
 *
 * The same row on the glance and in the detail view; the detail view prints
 * the exact reset date and says why a limit has no data.
 */
export function LimitRow({
	window,
	now,
	detail = false,
}: {
	window: QuotaWindow;
	now: number;
	detail?: boolean;
}) {
	const { shown, level, badge } = windowDisplay(window);
	const pace = timePassedPercent(window, now);
	return (
		<div className={`lrow ${limitClasses(window, level)}`}>
			<div className="lrow-top">
				<span className="lrow-label">{LIMIT_LABEL[window.kind]}</span>
				{badge !== null && <Badge window={window} text={badge} />}
				<span className="wv">
					{shown === null ? (
						<span className="nodata">No data</span>
					) : (
						<>
							<b className="num">{shown}%</b> used
						</>
					)}
				</span>
			</div>
			<Bar shown={shown} pace={pace} />
			{shown === null ? (
				detail && (
					<div className="lrow-meta">
						The last reading had no value for this limit.
					</div>
				)
			) : (
				<div className="lrow-meta">
					<span className="left">{100 - shown}% left</span>
					{detail ? (
						<span className="wr">{exactReset(window, now)}</span>
					) : (
						<ResetTime resetsAt={window.resetsAt} now={now} className="wr" />
					)}
					{pace !== null && (
						<span className="sr-only">
							, {Math.round(pace)}% of the window’s time has passed
						</span>
					)}
				</div>
			)}
		</div>
	);
}
