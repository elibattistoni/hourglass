/** The pieces that show one limit: rings, legend key, row, reset time. */
import {
	isTimestamp,
	type QuotaWindow,
	WINDOW_KINDS,
	type WindowKind,
} from "@ai-usage-monitor/core";
import { type MouseEvent, useRef, useState } from "react";
import { LIMIT_LABEL } from "./copy";
import { exactTime, resetText, windowDisplay } from "./format";
import { Tip } from "./Tip";

/** Class names that set a limit's colours (see styles.css). */
export function limitClasses(window: QuotaWindow, level: string): string {
	const classes = [`k-${window.kind}`, `lvl-${level}`, `st-${window.state}`];
	if (window.state === "stale") classes.push("is-stale");
	return classes.join(" ");
}

const RADIUS: Record<WindowKind, number> = { fiveHour: 42, weekly: 29 };
/** Half the ring's stroke width: where an empty ring's edges go. */
const HALF_STROKE = 4.5;

/** Which ring the pointer is over, and where (relative to the rings). */
interface RingHover {
	kind: WindowKind;
	x: number;
	y: number;
}

/**
 * Two concentric rings, outer 5 hours, inner week, each filled clockwise from
 * the top with the percentage used. `pathLength` 100 makes the dash length
 * the percentage. Hovering a ring shows its limit and % used in a tooltip
 * outlined in the ring's colour. Decorative for screen readers: the rows
 * carry every value.
 */
export function Rings({
	windows,
}: {
	windows: Record<WindowKind, QuotaWindow>;
}) {
	const [hover, setHover] = useState<RingHover | null>(null);
	const wrapRef = useRef<HTMLDivElement>(null);
	const track = (kind: WindowKind) => ({
		onMouseMove: (event: MouseEvent) => {
			const box = wrapRef.current?.getBoundingClientRect();
			if (box === undefined) return;
			setHover({
				kind,
				x: event.clientX - box.left,
				y: event.clientY - box.top,
			});
		},
		onMouseLeave: () => setHover(null),
	});
	const hovered = hover === null ? null : windows[hover.kind];
	const hoveredDisplay = hovered === null ? null : windowDisplay(hovered);
	return (
		<div className="ring-wrap" ref={wrapRef}>
			<svg className="ring" viewBox="0 0 100 100" aria-hidden="true">
				{WINDOW_KINDS.map((kind) => {
					const window = windows[kind];
					const { shown, level } = windowDisplay(window);
					const r = RADIUS[kind];
					return (
						// biome-ignore lint/a11y/noStaticElementInteractions: hover only repeats the % used that the rows show as text
						<g
							key={kind}
							className={limitClasses(window, level)}
							{...track(kind)}
						>
							{shown === null ? (
								<circle className="track-none" cx="50" cy="50" r={r} />
							) : (
								<circle className="track" cx="50" cy="50" r={r} />
							)}
							{shown === 0 && (
								// An empty track is the whole graphic, so it gets thin edges.
								<>
									<circle
										className="edge"
										cx="50"
										cy="50"
										r={r - HALF_STROKE}
									/>
									<circle
										className="edge"
										cx="50"
										cy="50"
										r={r + HALF_STROKE}
									/>
								</>
							)}
							{shown !== null && shown > 0 && (
								<circle
									className="arc"
									cx="50"
									cy="50"
									r={r}
									pathLength={100}
									strokeDasharray={`${shown} 100`}
								/>
							)}
						</g>
					);
				})}
			</svg>
			{hover !== null && hovered !== null && hoveredDisplay !== null && (
				<div
					className={`ring-tip ${limitClasses(hovered, hoveredDisplay.level)}`}
					style={{ left: hover.x, top: hover.y }}
					aria-hidden="true"
				>
					<span className="ring-tip-label">{LIMIT_LABEL[hover.kind]}</span>
					<span className="ring-tip-value">
						{hoveredDisplay.shown === null
							? "no data"
							: `${hoveredDisplay.shown}% used`}
					</span>
				</div>
			)}
		</div>
	);
}

/**
 * Legend: a 16 px copy of the rings with this limit's ring drawn in its
 * colour, so it names the ring by position and works without colour.
 */
export function LegendKey({ kind }: { kind: WindowKind }) {
	return (
		<svg className="key" viewBox="0 0 16 16" aria-hidden="true">
			<circle
				cx="8"
				cy="8"
				r="6.5"
				className={kind === "fiveHour" ? "on" : undefined}
			/>
			<circle
				cx="8"
				cy="8"
				r="2.75"
				className={kind === "weekly" ? "on" : undefined}
			/>
		</svg>
	);
}

/** `resets in` **2h 14m**, with the exact time in a tooltip. */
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
	const content = (
		<>
			{lead}
			{time !== null && <strong>{time}</strong>}
		</>
	);
	if (!isTimestamp(resetsAt))
		return <span className={className}>{content}</span>;
	return (
		<Tip className={className} tip={exactTime(resetsAt)}>
			{content}
		</Tip>
	);
}

/**
 * One limit on a card: label, percentage used, level word, reset time. CSS
 * lays it out as a two-by-two row on a wide card and as a column on a narrow
 * one.
 */
export function LimitRow({
	window,
	now,
}: {
	window: QuotaWindow;
	now: number;
}) {
	const { shown, level, badge } = windowDisplay(window);
	return (
		<div className={`li ${limitClasses(window, level)}`}>
			<span className="label">
				<LegendKey kind={window.kind} />
				{LIMIT_LABEL[window.kind]}
			</span>
			<span className="wv">
				{shown === null ? (
					<span className="nodata">no data</span>
				) : (
					<>
						<b className="num">{shown}%</b> used
					</>
				)}
			</span>
			{badge !== null && <Badge window={window} text={badge} />}
			{shown !== null && (
				<ResetTime resetsAt={window.resetsAt} now={now} className="wr" />
			)}
		</div>
	);
}

/** The level word, or a neutral `Reset` pill. */
export function Badge({ window, text }: { window: QuotaWindow; text: string }) {
	return (
		<span className={window.state === "reset" ? "badge badge-reset" : "badge"}>
			{text}
		</span>
	);
}
