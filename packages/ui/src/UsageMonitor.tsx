/**
 * The whole UI: the glance view or one tool's detail view. It receives data
 * and callbacks and reads nothing itself, so the dashboard and the R0.2
 * popover use it unchanged.
 */
import { type ToolId, type ToolUsage, usageAt } from "@ai-usage-monitor/core";
import { type ReactNode, useEffect, useRef } from "react";
import { Brand } from "./Brand";
import { SkeletonCard, ToolCard } from "./card";
import {
	type Connection,
	ConnectionAnnouncer,
	ConnectionStatus,
	LostBanner,
	SlowHint,
} from "./connection";
import {
	APP_TITLE,
	SERVER_START_COMMAND,
	SHORT_LABEL,
	TOOL_IDS,
	TOOL_NAME,
} from "./copy";
import { DetailView, type TokenRow } from "./detail";
import { LEVEL_WORD } from "./format";
import {
	HeadlineAnnouncer,
	headline as headlineOf,
	limitsAtLevel,
} from "./headline";
import { PaceNote, showsPace } from "./limits";
import type { UsageSnapshot } from "./snapshot";
import {
	RefreshButton,
	type ThemePreference,
	ThemeSwitch,
} from "./ThemeSwitch";

/** `glance`, or the tool whose detail view is open. */
export type View = "glance" | ToolId;

export interface UsageMonitorProps {
	/** The last data received, or `null` before the first message. */
	snapshot: UsageSnapshot | null;
	connection: Connection;
	/** The current time (Unix seconds); every relative time uses it. */
	now: number;
	view: View;
	onOpen: (tool: ToolId) => void;
	onBack: () => void;
	onRetry: () => void;
	/**
	 * Tokens by model per tool. A tool missing here shows "Token counts
	 * couldn't be read"; an empty list, "No token counts yet".
	 */
	tokens?: Partial<Record<ToolId, readonly TokenRow[]>>;
	/** Tighter padding, for the popover. */
	compact?: boolean;
	/**
	 * The theme switch in the glance header (System / Light / Dark). Left out
	 * when `onThemeChange` is missing, e.g. in the popover, which follows its
	 * host. The caller applies the theme (`data-theme`, see styles.css).
	 */
	theme?: ThemePreference;
	onThemeChange?: (theme: ThemePreference) => void;
	/**
	 * The Refresh button in the glance header, left out when missing. It asks
	 * the source for fresh numbers now; `refreshing` spins its icon.
	 */
	onRefresh?: () => void;
	refreshing?: boolean;
	/**
	 * Where each tool's numbers come from, for the detail view, in place of
	 * the tools' own sources: the demo says its numbers are made up.
	 */
	sources?: Partial<Record<ToolId, ReactNode>>;
	/**
	 * The connection states are acted out, as in the demo: the lost-connection
	 * banner, its announcement and the start-server hint begin with
	 * "Simulated:".
	 */
	simulated?: boolean;
}

/**
 * Each tool's usage as of `now`: data age, stale and reset move on with the
 * clock between messages, and while disconnected.
 */
export function toolsAt(
	snapshot: UsageSnapshot,
	now: number,
): Record<ToolId, ToolUsage> {
	return {
		claude: usageAt(snapshot.tools.claude, now),
		codex: usageAt(snapshot.tools.codex, now),
	};
}

/**
 * The page title, led by any limit that needs attention, e.g.
 * `Codex 5h low · AI usage`.
 */
export function tabTitle(tools: Record<ToolId, ToolUsage> | null): string {
	const alerts = limitsAtLevel(tools).map(
		({ tool, kind, level }) =>
			`${TOOL_NAME[tool]} ${SHORT_LABEL[kind]} ${LEVEL_WORD[level].toLowerCase()}`,
	);
	return [...alerts, APP_TITLE].join(" · ");
}

export function UsageMonitor({
	snapshot,
	connection,
	now,
	view,
	onOpen,
	onBack,
	onRetry,
	tokens,
	compact = false,
	theme = "system",
	onThemeChange,
	onRefresh,
	refreshing = false,
	sources,
	simulated = false,
}: UsageMonitorProps) {
	const rootRef = useRef<HTMLElement>(null);
	const shownView = useRef(view);

	// Moving between views moves focus: to Back when a detail view opens, and
	// back to that tool's Details button when it closes.
	useEffect(() => {
		const previous = shownView.current;
		shownView.current = view;
		const root = rootRef.current;
		if (previous === view || root === null) return;
		// Before the first data the cards are placeholders without Details,
		// so focus goes to the page heading rather than nowhere.
		const target =
			view === "glance"
				? (root.querySelector<HTMLElement>(`[data-open="${previous}"]`) ??
					root.querySelector<HTMLElement>(".apphead h1"))
				: root.querySelector<HTMLElement>("[data-back]");
		target?.focus();
	}, [view]);

	const tools = snapshot === null ? null : toolsAt(snapshot, now);
	const disconnected = connection.state === "disconnected";
	const headline = headlineOf(tools, connection, now);
	// No data after 10 s: the start command, in the glance and detail views.
	const slow =
		tools === null && connection.state === "connecting" && connection.slow;
	const classes = ["app"];
	if (disconnected) classes.push("dimmed");
	if (compact) classes.push("compact");

	let body: ReactNode;
	if (view !== "glance") {
		body = (
			<DetailView
				tool={view}
				usage={tools?.[view] ?? null}
				connection={connection}
				now={now}
				tokens={tokens?.[view]}
				slowHint={
					slow ? (
						<SlowHint command={SERVER_START_COMMAND} simulated={simulated} />
					) : null
				}
				source={sources?.[view]}
				simulated={simulated}
				onBack={onBack}
				onRetry={onRetry}
			/>
		);
	} else {
		body = (
			<>
				<header className="apphead">
					<div className="apptitle">
						<Brand />
						{/* Focusable from code only: where focus lands after Back while loading. */}
						<h1 tabIndex={-1}>{headline.title}</h1>
						{headline.line !== null && (
							<p className="headline-line">{headline.line}</p>
						)}
					</div>
					<div className="head-tools">
						<ConnectionStatus connection={connection} onRetry={onRetry} />
						{onRefresh !== undefined && (
							<RefreshButton refreshing={refreshing} onRefresh={onRefresh} />
						)}
						{onThemeChange !== undefined && (
							<ThemeSwitch theme={theme} onChange={onThemeChange} />
						)}
					</div>
				</header>
				{connection.state === "disconnected" && (
					<LostBanner
						lastMessageAt={connection.lastMessageAt}
						now={now}
						simulated={simulated}
					/>
				)}
				<div className="cards">
					{TOOL_IDS.map((tool) =>
						tools === null ? (
							<SkeletonCard key={tool} tool={tool} />
						) : (
							<ToolCard
								key={tool}
								usage={tools[tool]}
								now={now}
								onOpen={onOpen}
							/>
						),
					)}
				</div>
				{tools !== null && showsPace(Object.values(tools), now) && <PaceNote />}
				{slow && (
					<SlowHint command={SERVER_START_COMMAND} simulated={simulated} />
				)}
			</>
		);
	}
	return (
		<main ref={rootRef} className={classes.join(" ")}>
			<ConnectionAnnouncer connection={connection} simulated={simulated} />
			<HeadlineAnnouncer headline={headline} />
			{body}
		</main>
	);
}
