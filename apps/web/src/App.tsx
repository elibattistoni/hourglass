import type { ToolId } from "@ai-usage-monitor/core";
import {
	type Connection,
	type ThemePreference,
	type TokenRow,
	tabTitle,
	toolsAt,
	UsageMonitor,
	type UsageSnapshot,
	type View,
} from "@ai-usage-monitor/ui";
import { useEffect, useState, useSyncExternalStore } from "react";
import { DEMO_TOKENS, demoSnapshot } from "./demo";
import { UsageStream } from "./stream";
import { applyTheme, browserStorage, loadTheme, saveTheme } from "./theme";

/** Relative times update this often (docs/ui-design.md, "Numbers and times"). */
export const TICK_MS = 30_000;

const nowSeconds = () => Math.floor(Date.now() / 1000);

/** The current time in Unix seconds, updated every 30 s and on `bump`. */
function useNow(bump: unknown): number {
	const [now, setNow] = useState(nowSeconds);
	useEffect(() => {
		const timer = setInterval(() => setNow(nowSeconds()), TICK_MS);
		return () => clearInterval(timer);
	}, []);
	// biome-ignore lint/correctness/useExhaustiveDependencies: `bump` (new data) is the trigger
	useEffect(() => setNow(nowSeconds()), [bump]);
	return now;
}

/** `#claude` and `#codex` name the open detail view, so a reload keeps it. */
export function viewFromHash(hash: string): View {
	const id = hash.replace(/^#/, "");
	return id === "claude" || id === "codex" ? id : "glance";
}

/** Marks a history entry whose detail view was opened from the cards. */
const OPENED_FROM_CARDS = "ai-usage-monitor:opened-from-cards";

function openedFromCards(): boolean {
	const state: unknown = history.state;
	return (
		typeof state === "object" &&
		state !== null &&
		(state as Record<string, unknown>)[OPENED_FROM_CARDS] === true
	);
}

/**
 * The open view, from the URL hash. Opening a detail view adds a history
 * entry that remembers it was opened from the cards, so Back can go back to
 * them without touching other entries; a detail view reached any other way
 * (a typed or bookmarked URL, a hash change) gets a new cards entry instead.
 * Each entry carries its own origin, so the browser's Back and Forward can't
 * confuse it.
 */
function useHashView(): [View, (tool: ToolId) => void, () => void] {
	const [view, setView] = useState(() => viewFromHash(location.hash));
	useEffect(() => {
		const sync = () => setView(viewFromHash(location.hash));
		addEventListener("hashchange", sync);
		addEventListener("popstate", sync);
		return () => {
			removeEventListener("hashchange", sync);
			removeEventListener("popstate", sync);
		};
	}, []);
	const open = (tool: ToolId) => {
		history.pushState({ [OPENED_FROM_CARDS]: true }, "", `#${tool}`);
		setView(tool);
	};
	const back = () => {
		if (openedFromCards()) {
			history.back();
			return;
		}
		history.pushState(null, "", location.pathname + location.search);
		setView("glance");
	};
	return [view, open, back];
}

interface Source {
	snapshot: UsageSnapshot | null;
	connection: Connection;
	retry: () => void;
	refresh: () => void;
	refreshing: boolean;
	tokens: Partial<Record<ToolId, readonly TokenRow[]>>;
}

function useLiveSource(url: string): Source {
	const [stream] = useState(() => new UsageStream(url));
	useEffect(() => {
		stream.start();
		return () => stream.stop();
	}, [stream]);
	const state = useSyncExternalStore(stream.subscribe, stream.getState);
	return {
		...state,
		retry: stream.retryNow,
		refresh: stream.refresh,
		tokens: state.snapshot?.tokens ?? {},
	};
}

const LIVE: Connection = { state: "live" };

function useDemoSource(): Source {
	const [snapshot, setSnapshot] = useState(() => demoSnapshot(nowSeconds()));
	return {
		snapshot,
		connection: LIVE,
		retry: () => {},
		// Fake data made again for the current time.
		refresh: () => setSnapshot(demoSnapshot(nowSeconds())),
		refreshing: false,
		tokens: DEMO_TOKENS,
	};
}

/** The theme switch's choice: applied to the page and remembered. */
function useTheme(): [ThemePreference, (theme: ThemePreference) => void] {
	const [theme, setTheme] = useState(() => loadTheme(browserStorage()));
	useEffect(() => {
		applyTheme(document.documentElement, theme);
	}, [theme]);
	const change = (next: ThemePreference) => {
		saveTheme(browserStorage(), next);
		setTheme(next);
	};
	return [theme, change];
}

function Dashboard({ source }: { source: Source }) {
	const now = useNow(source.snapshot);
	const [view, open, back] = useHashView();
	const [theme, setTheme] = useTheme();
	const title = tabTitle(
		source.snapshot === null ? null : toolsAt(source.snapshot, now),
	);
	useEffect(() => {
		document.title = title;
	}, [title]);
	return (
		<UsageMonitor
			snapshot={source.snapshot}
			connection={source.connection}
			now={now}
			view={view}
			onOpen={open}
			onBack={back}
			onRetry={source.retry}
			tokens={source.tokens}
			theme={theme}
			onThemeChange={setTheme}
			onRefresh={source.refresh}
			refreshing={source.refreshing}
		/>
	);
}

/** The dashboard fed by the local server's live updates. */
export function LiveApp({ url = "/api/events" }: { url?: string }) {
	return <Dashboard source={useLiveSource(url)} />;
}

/** The dashboard with fake data, for the static demo build. */
export function DemoApp() {
	return <Dashboard source={useDemoSource()} />;
}
