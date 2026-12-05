/**
 * Dev-only gallery: every state of the UI at the mockup's widths, in light and
 * dark, to compare with docs/ui-mockup.html. Served by `pnpm dev` at
 * /gallery.html; not part of the production build.
 */
import "@ai-usage-monitor/ui/styles.css";
import type { ToolId } from "@ai-usage-monitor/core";
import {
	type Connection,
	type ThemePreference,
	UsageMonitor,
	type UsageSnapshot,
	type View,
} from "@ai-usage-monitor/ui";
import {
	at,
	SAMPLE_NOW,
	SAMPLE_TOKENS,
	sampleSnapshot,
} from "@ai-usage-monitor/ui/samples";
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";

type Theme = "light" | "dark";

interface FrameProps {
	caption: string;
	snapshot: UsageSnapshot | null;
	connection?: Connection;
	view?: View;
	width?: number;
	/** A fixed theme; otherwise the one picked at the top. */
	theme?: Theme;
	compact?: boolean;
}

const LIVE: Connection = { state: "live" };
const lost = (): Connection => ({
	state: "disconnected",
	lastMessageAt: at(1, 13, 14),
	retryAt: Date.now() + 8000,
});

function Frame(props: FrameProps & { picked: Theme }) {
	const [view, setView] = useState<View>(props.view ?? "glance");
	const [connection, setConnection] = useState(props.connection ?? LIVE);
	// Each dashboard frame has its own working theme switch; the popover
	// frames have none, like the popover.
	const [own, setOwn] = useState<ThemePreference>("system");
	const frameTheme = own === "system" ? (props.theme ?? props.picked) : own;
	const themeProps = props.compact
		? {}
		: { theme: own, onThemeChange: setOwn, onRefresh: () => {} };
	return (
		<figure className="shot">
			<figcaption>{props.caption}</figcaption>
			<div
				className="frame"
				data-theme={frameTheme}
				style={{ width: props.width ?? 960 }}
			>
				<UsageMonitor
					snapshot={props.snapshot}
					connection={connection}
					now={SAMPLE_NOW}
					view={view}
					onOpen={(tool: ToolId) => setView(tool)}
					onBack={() => setView("glance")}
					onRetry={() => setConnection(lost())}
					tokens={SAMPLE_TOKENS}
					compact={props.compact ?? false}
					{...themeProps}
				/>
			</div>
		</figure>
	);
}

function Gallery() {
	const [theme, setTheme] = useState<Theme>(() =>
		matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light",
	);
	const both = sampleSnapshot();
	const one = (
		tool: ToolId,
		name: Parameters<typeof sampleSnapshot>[0],
	): UsageSnapshot => {
		const s =
			tool === "claude"
				? sampleSnapshot(name, "no-source")
				: sampleSnapshot("no-source", name);
		return s;
	};
	const f = (p: FrameProps) => <Frame key={p.caption} {...p} picked={theme} />;
	const state = (p: FrameProps) => f({ width: 520, ...p });
	return (
		<div className="sheet">
			<h1>UI gallery</h1>
			<p>
				Every state at the mockup's widths. Sample time: Tue 1 Dec 2026, 13:15.
				Theme for the frames without a fixed one:{" "}
				<button type="button" onClick={() => setTheme("light")}>
					Light
				</button>{" "}
				<button type="button" onClick={() => setTheme("dark")}>
					Dark
				</button>
			</p>
			<h2>Glance</h2>
			<div className="row">
				{f({ caption: "Light · 960 px", snapshot: both, theme: "light" })}
				{f({ caption: "Dark · 960 px", snapshot: both, theme: "dark" })}
				{f({ caption: "Half-width · 700 px", snapshot: both, width: 700 })}
				{f({ caption: "Phone · 400 px", snapshot: both, width: 400 })}
				{f({
					caption: "Narrowest page, stale with a plan · 320 px",
					snapshot: sampleSnapshot("claudeStale", "codexStaleLow"),
					width: 320,
				})}
			</div>
			<h2>Title and pace mark</h2>
			<div className="row">
				{f({
					caption: "Almost out, and a second limit low · 960 px",
					snapshot: sampleSnapshot("claudeWeekAlmostOut", "codexLow"),
				})}
				{f({
					caption: "Same · 400 px",
					snapshot: sampleSnapshot("claudeWeekAlmostOut", "codexLow"),
					width: 400,
				})}
				{state({
					caption: "No limit at a level",
					snapshot: sampleSnapshot("claudeOk", "codexHalf"),
				})}
				{state({
					caption: "Limit reached, and two more at a level",
					snapshot: sampleSnapshot("claudeWeekAlmostOut", "codexOut"),
				})}
				{state({
					caption: "Reset time unknown: no pace mark",
					snapshot: sampleSnapshot("claudeNoReset", "codexLow"),
				})}
			</div>
			<h2>Detail</h2>
			<div className="row">
				{f({
					caption: "Claude · light",
					snapshot: both,
					view: "claude",
					theme: "light",
				})}
				{f({
					caption: "Codex · dark",
					snapshot: both,
					view: "codex",
					theme: "dark",
				})}
			</div>
			<h2>States (520 px)</h2>
			<div className="row">
				{state({
					caption: "Connecting, after 10 s",
					snapshot: null,
					connection: { state: "connecting", slow: true },
				})}
				{state({ caption: "Disconnected", snapshot: both, connection: lost() })}
				{state({
					caption: "Disconnected · detail",
					snapshot: both,
					connection: lost(),
					view: "claude",
				})}
				{state({
					caption: "Stale",
					snapshot: sampleSnapshot("claudeStale", "codexStaleLow"),
				})}
				{state({
					caption: "Stale · detail",
					snapshot: sampleSnapshot("claudeStale", "codexStaleLow"),
					view: "codex",
				})}
				{state({
					caption: "Reset (5 hours)",
					snapshot: one("codex", "codexReset"),
				})}
				{state({
					caption: "Limit reached",
					snapshot: one("codex", "codexOut"),
				})}
				{state({
					caption: "One limit missing",
					snapshot: one("codex", "codexHalf"),
				})}
				{state({
					caption: "One limit missing · detail",
					snapshot: one("codex", "codexHalf"),
					view: "codex",
				})}
				{state({
					caption: "Unavailable · no source",
					snapshot: sampleSnapshot("no-source", "no-source"),
				})}
				{state({
					caption: "Unavailable · no limit data",
					snapshot: sampleSnapshot("no-quota-data", "no-quota-data"),
				})}
			</div>
			<h2>Popover (320 px)</h2>
			<div className="row">
				{f({ caption: "Glance", snapshot: both, width: 320, compact: true })}
				{f({
					caption: "Detail",
					snapshot: both,
					width: 320,
					compact: true,
					view: "codex",
				})}
				{f({
					caption: "Connecting",
					snapshot: null,
					width: 320,
					compact: true,
					connection: { state: "connecting", slow: false },
				})}
			</div>
		</div>
	);
}

const root = document.getElementById("root");
if (root === null) throw new Error("gallery.html has no #root element");
createRoot(root).render(
	<StrictMode>
		<Gallery />
	</StrictMode>,
);
