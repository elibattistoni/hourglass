/** A tool's detail view: limits, where the data comes from, tokens. */
import {
	isTimestamp,
	type ToolId,
	type ToolUsage,
	WINDOW_KINDS,
} from "@ai-usage-monitor/core";
import type { ReactNode } from "react";
import { EmptyState, SkeletonRow } from "./card";
import { type Connection, ConnectionStatus, LostBanner } from "./connection";
import { REPLIER, TOOL_NAME } from "./copy";
import { ageText, calendarTime, compactNumber, fullNumber } from "./format";
import { LimitRow, PaceNote, showsPace } from "./limits";
import { Tip } from "./Tip";

/** Tokens one model used. */
export interface TokenRow {
	model: string;
	today: number;
	week: number;
}

/**
 * Where the numbers come from and when they update. Product names only, so
 * the page doesn't suggest it watches claude.ai or ChatGPT directly.
 */
const SOURCE: Record<ToolId, ReactNode> = {
	claude: (
		<>
			From Claude Code’s status line.{" "}
			<strong>The reading updates after Claude Code replies.</strong> Use on
			claude.ai or another computer shows up in the next reading after that.
		</>
	),
	codex: (
		<>
			From Codex’s session logs.{" "}
			<strong>The reading updates after Codex replies.</strong> Use in ChatGPT
			or on another computer shows up in the next reading after that.
		</>
	),
};

/**
 * Tokens by model. `rows` is `undefined` when there are no token counts to
 * show (the logs couldn't be read), and empty when the logs have none yet.
 */
export function TokenTable({
	tool,
	rows,
}: {
	tool: ToolId;
	rows: readonly TokenRow[] | undefined;
}) {
	if (rows === undefined) {
		return <p className="hint">Token counts couldn’t be read.</p>;
	}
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
	// The exact count on hover, keyboard focus and touch (a tap focuses).
	const cell = (n: number) => (
		<td>
			<Tip tip={fullNumber(n)}>{compactNumber(n)}</Tip>
		</td>
	);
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
	slowHint = null,
	source,
	simulated = false,
}: {
	tool: ToolId;
	/** `null` while connecting. */
	usage: ToolUsage | null;
	connection: Connection;
	now: number;
	/** `undefined` when there are no token counts to show. */
	tokens: readonly TokenRow[] | undefined;
	onBack: () => void;
	onRetry: () => void;
	/** How to start the server, after 10 s without data. */
	slowHint?: ReactNode;
	/** Where the numbers come from, in place of the tool's own sources (the demo's). */
	source?: ReactNode;
	/** The connection states are acted out (the demo): the lost banner says so. */
	simulated?: boolean;
}) {
	let limits: ReactNode;
	let captured: ReactNode = "–";
	let plan = "–";
	if (usage === null) {
		limits = (
			<div className="lims">
				<div className="lim" aria-hidden="true">
					<SkeletonRow />
				</div>
				<div className="lim" aria-hidden="true">
					<SkeletonRow />
				</div>
			</div>
		);
	} else if (usage.state === "unavailable") {
		limits = <EmptyState tool={tool} reason={usage.reason} />;
	} else {
		limits = (
			<div className="lims">
				{WINDOW_KINDS.map((kind) => (
					<div key={kind} className="lim">
						<LimitRow window={usage.windows[kind]} now={now} detail />
					</div>
				))}
			</div>
		);
		if (showsPace([usage], now)) {
			limits = (
				<>
					{limits}
					<PaceNote />
				</>
			);
		}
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
				<LostBanner
					lastMessageAt={connection.lastMessageAt}
					now={now}
					simulated={simulated}
				/>
			)}
			{slowHint}
			<section>
				<h2 className="section-label">Limits</h2>
				{limits}
			</section>
			<section>
				<h2 className="section-label">Data source</h2>
				<dl className="facts">
					<dt>Captured</dt>
					<dd>{captured}</dd>
					<dt>Plan</dt>
					<dd>{plan}</dd>
					<dt>Source</dt>
					<dd className="from">{source ?? SOURCE[tool]}</dd>
				</dl>
			</section>
			<section>
				<h2 className="section-label">Tokens by model</h2>
				<TokenTable tool={tool} rows={tokens} />
			</section>
		</div>
	);
}
