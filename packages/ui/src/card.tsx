/** A tool's card on the glance view. */
import {
	type AvailableUsage,
	isTimestamp,
	type ToolId,
	type ToolUsage,
	type UnavailableReason,
	WINDOW_KINDS,
} from "@ai-usage-monitor/core";
import type { ReactNode } from "react";
import { REPLIER, TOOL_NAME } from "./copy";
import { ageText, exactTime, windowDisplay } from "./format";
import { LimitRow, Rings } from "./limits";
import { Tip } from "./Tip";

const EMPTY: Record<
	ToolId,
	Record<UnavailableReason, { title: string; text: ReactNode }>
> = {
	claude: {
		"no-source": {
			title: "Claude limits not set up",
			text: "The status-line script saves them. Add it once (README, “Status line”); numbers appear after Claude Code’s next reply.",
		},
		"no-quota-data": {
			title: "No limit data yet",
			text: "Claude Code reports limits after the first reply in a session, on Pro, Max and Ultra.",
		},
	},
	codex: {
		"no-source": {
			title: "No Codex data on this computer",
			text: (
				<>
					No session logs in <code>~/.codex</code>. Use Codex once, or set{" "}
					<code>CODEX_HOME</code>.
				</>
			),
		},
		"no-quota-data": {
			title: "No limit data in the Codex logs yet",
			text: "They arrive with Codex’s next reply.",
		},
	},
};

/** Why a tool has no numbers, and what to do about it. */
export function EmptyState({
	tool,
	reason,
}: {
	tool: ToolId;
	reason: UnavailableReason;
}) {
	const { title, text } = EMPTY[tool][reason];
	return (
		<div className="empty">
			<b>{title}</b>
			<p>{text}</p>
		</div>
	);
}

function DetailsButton({
	tool,
	onOpen,
}: {
	tool: ToolId;
	onOpen: (tool: ToolId) => void;
}) {
	return (
		<button
			className="details"
			type="button"
			data-open={tool}
			onClick={() => onOpen(tool)}
		>
			Details<span className="sr-only">, {TOOL_NAME[tool]}</span>
			<span aria-hidden="true"> ›</span>
		</button>
	);
}

/** Tool name, plan chip, `Old data` chip and data age. */
function CardHead({ usage }: { usage: AvailableUsage }) {
	const age = `as of ${ageText(usage.ageSeconds)}`;
	return (
		<div className="card-head">
			<h2>{TOOL_NAME[usage.tool]}</h2>
			{usage.plan !== null && <span className="chip">{usage.plan}</span>}
			{usage.state === "stale" && (
				<span className="chip chip-old">Old data</span>
			)}
			{isTimestamp(usage.capturedAt) ? (
				<Tip className="age" tip={exactTime(usage.capturedAt)}>
					{age}
				</Tip>
			) : (
				<span className="age">{age}</span>
			)}
		</div>
	);
}

export function ToolCard({
	usage,
	now,
	onOpen,
}: {
	usage: ToolUsage;
	now: number;
	onOpen: (tool: ToolId) => void;
}) {
	const details = <DetailsButton tool={usage.tool} onOpen={onOpen} />;
	if (usage.state === "unavailable") {
		return (
			<article className="card">
				<div className="card-head">
					<h2>{TOOL_NAME[usage.tool]}</h2>
				</div>
				<EmptyState tool={usage.tool} reason={usage.reason} />
				<div className="card-foot">{details}</div>
			</article>
		);
	}
	const stale = usage.state === "stale";
	const windows = WINDOW_KINDS.map((kind) => usage.windows[kind]);
	const hints: string[] = [];
	if (stale) hints.push(`Updates when ${REPLIER[usage.tool]} replies.`);
	if (windows.some((w) => w.state === "reset")) {
		hints.push("New numbers come with the next reply.");
	}
	// Without any level word the narrow layout leaves that row out.
	const anyBadge = windows.some((w) => windowDisplay(w).badge !== null);
	return (
		<article className={stale ? "card is-stale" : "card"}>
			<CardHead usage={usage} />
			<div className="lv">
				<Rings windows={usage.windows} />
				<div className={anyBadge ? "lgrid" : "lgrid no-badge"}>
					{windows.map((w) => (
						<LimitRow key={w.kind} window={w} now={now} />
					))}
				</div>
			</div>
			<div className="card-foot">
				{hints.length > 0 && <p className="hint">{hints.join(" ")}</p>}
				{details}
			</div>
		</article>
	);
}

/** Grey placeholders in the shape of a loaded card, while connecting. */
export function SkeletonCard({ tool }: { tool: ToolId }) {
	return (
		<article className="card" aria-hidden="true">
			<div className="card-head">
				<h2>{TOOL_NAME[tool]}</h2>
			</div>
			<div className="lv">
				<div className="skel skel-ring" />
				<div className="lgrid">
					{[0, 1].map((i) => (
						<div key={i} className="skel-li">
							<div className="skel skel-value" />
							<div className="skel skel-reset" />
						</div>
					))}
				</div>
			</div>
		</article>
	);
}
