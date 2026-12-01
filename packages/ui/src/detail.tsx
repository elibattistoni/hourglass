/** A tool's detail view: limits as bars, where the data comes from, tokens. */
import {
	isTimestamp,
	type QuotaWindow,
	type ToolId,
	type ToolUsage,
	WINDOW_KINDS,
} from "@ai-usage-monitor/core";
import type { ReactNode } from "react";
import { EmptyState } from "./card";
import { type Connection, ConnectionStatus, LostBanner } from "./connection";
import { LIMIT_LABEL, REPLIER, TOOL_NAME } from "./copy";
import {
	ageText,
	calendarTime,
	compactNumber,
	duration,
	fullNumber,
	windowDisplay,
} from "./format";
import { Badge, limitClasses } from "./limits";

/** Tokens one model used. */
export interface TokenRow {
	model: string;
	today: number;
	week: number;
}

const SOURCE: Record<ToolId, ReactNode> = {
	claude: (
		<>
			Claude Code’s status line, <strong>each time Claude Code replies</strong>.
			Use on claude.ai or another computer shows up only after that.
		</>
	),
	codex: (
		<>
			Codex’s session logs, <strong>each time Codex replies</strong>. Use in
			ChatGPT or on another computer shows up only after that.
		</>
	),
};

/** The smaller line under a bar: what's left and the exact reset. */
function limitFacts(window: QuotaWindow, shown: number | null, now: number) {
	if (shown === null) return "The last reading had no value for this limit.";
	const { resetsAt } = window;
	if (window.state === "reset" && isTimestamp(resetsAt)) {
		return (
			<>
				Reset at <strong>{calendarTime(resetsAt, now)}</strong>. New numbers
				come with the next reply.
			</>
		);
	}
	const left = `${100 - shown}% left`;
	if (!isTimestamp(resetsAt)) return `${left} · reset time unknown`;
	return (
		<>
			{left} · resets <strong>{calendarTime(resetsAt, now)}</strong>, in{" "}
			{duration(resetsAt - now)}
		</>
	);
}

function LimitPanel({ window, now }: { window: QuotaWindow; now: number }) {
	const { shown, level, badge } = windowDisplay(window);
	return (
		<div className="lim">
			<div className={`win ${limitClasses(window, level)}`}>
				<div className="win-top">
					<span className="wl">{LIMIT_LABEL[window.kind]}</span>
					{badge !== null && <Badge window={window} text={badge} />}
					<span className="wv">
						{shown === null ? (
							<span className="nodata">no data</span>
						) : (
							<>
								<b className="num">{shown}%</b> used
							</>
						)}
					</span>
				</div>
				<div className="bar" aria-hidden="true">
					<span style={{ width: `${shown ?? 0}%` }} />
				</div>
				<div className="wr">{limitFacts(window, shown, now)}</div>
			</div>
		</div>
	);
}

function SkeletonPanel() {
	return (
		<div className="lim" aria-hidden="true">
			<div className="win">
				<div className="skel skel-value" />
				<div className="skel skel-bar" />
				<div className="skel skel-reset" />
			</div>
		</div>
	);
}

export function TokenTable({
	tool,
	rows,
}: {
	tool: ToolId;
	rows: readonly TokenRow[];
}) {
	if (rows.length === 0) {
		return (
			<div className="empty">
				<b>No token counts yet</b>
				<p>
					Token counts per model appear here once {REPLIER[tool]} has been used
					today.
				</p>
			</div>
		);
	}
	const today = rows.reduce((sum, r) => sum + r.today, 0);
	const week = rows.reduce((sum, r) => sum + r.week, 0);
	const cell = (n: number) => <td title={fullNumber(n)}>{compactNumber(n)}</td>;
	return (
		<div className="tokwrap">
			<table className="tok">
				<thead>
					<tr>
						<th className="model">Model</th>
						<th>Today</th>
						<th>This week</th>
					</tr>
				</thead>
				<tbody>
					{rows.map((r) => (
						<tr key={r.model}>
							<td className="model">
								{r.model}
								<span
									className="share"
									aria-hidden="true"
									style={{
										width: `${week > 0 ? Math.round((r.week / week) * 100) : 0}%`,
									}}
								/>
							</td>
							{cell(r.today)}
							{cell(r.week)}
						</tr>
					))}
					<tr className="total">
						<td className="model">Total</td>
						{cell(today)}
						{cell(week)}
					</tr>
				</tbody>
			</table>
		</div>
	);
}

export function DetailView({
	tool,
	usage,
	connection,
	now,
	tokens,
	onBack,
	onRetry,
}: {
	tool: ToolId;
	/** `null` while connecting. */
	usage: ToolUsage | null;
	connection: Connection;
	now: number;
	tokens: readonly TokenRow[];
	onBack: () => void;
	onRetry: () => void;
}) {
	let limits: ReactNode;
	let captured: ReactNode = "–";
	let plan = "–";
	if (usage === null) {
		limits = (
			<div className="lims">
				<SkeletonPanel />
				<SkeletonPanel />
			</div>
		);
	} else if (usage.state === "unavailable") {
		limits = <EmptyState tool={tool} reason={usage.reason} />;
	} else {
		limits = (
			<div className="lims">
				{WINDOW_KINDS.map((kind) => (
					<LimitPanel key={kind} window={usage.windows[kind]} now={now} />
				))}
			</div>
		);
		captured = (
			<>
				{isTimestamp(usage.capturedAt)
					? `${calendarTime(usage.capturedAt, now)} · `
					: ""}
				{ageText(usage.ageSeconds)}
				{usage.state === "stale" && (
					<>
						{" "}
						<span className="chip chip-old">Old data</span>
					</>
				)}
			</>
		);
		plan = usage.plan ?? "not reported";
	}
	return (
		<div className="detail">
			<div className="detail-top">
				<div className="detail-nav">
					<button className="back" type="button" data-back onClick={onBack}>
						<span aria-hidden="true">‹ </span>Back
					</button>
					<ConnectionStatus connection={connection} onRetry={onRetry} />
				</div>
				<h1 className="detail-title">{TOOL_NAME[tool]} usage</h1>
			</div>
			{connection.state === "disconnected" && (
				<LostBanner lastMessageAt={connection.lastMessageAt} now={now} />
			)}
			<section>
				<h2 className="section-label">Limits</h2>
				{limits}
			</section>
			<section>
				<h2 className="section-label">Data</h2>
				<dl className="facts">
					<dt>Captured</dt>
					<dd>{captured}</dd>
					<dt>Plan</dt>
					<dd>{plan}</dd>
					<dt>From</dt>
					<dd className="from">{SOURCE[tool]}</dd>
				</dl>
			</section>
			<section>
				<h2 className="section-label">Tokens by model</h2>
				<TokenTable tool={tool} rows={tokens} />
			</section>
		</div>
	);
}
