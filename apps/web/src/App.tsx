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
import {
	type ReactNode,
	useEffect,
	useLayoutEffect,
	useState,
	useSyncExternalStore,
} from "react";
import { UsageStream } from "./stream";
import {
	APP_THEME,
	applyTheme,
	browserStorage,
	loadTheme,
	saveTheme,
	type ThemeSetup,
} from "./theme";

/** Relative times update this often (docs/ui-design.md, "Numbers and times"). */
export const TICK_MS = 30_000;

const nowSeconds = () => Math.floor(Date.now() / 1000);

/**
 * The current time in Unix seconds, updated every 30 s and on `bump`. Stands
 * still while `enabled` is false (a source with its own clock), and catches
 * up when it turns true again: before the page is painted, so it never shows
 * the old time for a frame.
 */
function useNow(bump: unknown, enabled: boolean): number {
	const [now, setNow] = useState(nowSeconds);
	useLayoutEffect(() => {
		if (!enabled) return;
		setNow(nowSeconds());
		const timer = setInterval(() => setNow(nowSeconds()), TICK_MS);
		return () => clearInterval(timer);
	}, [enabled]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: `bump` (new data) is the trigger
	useEffect(() => {
		if (enabled) setNow(nowSeconds());
	}, [bump]);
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

/** Where the dashboard's data comes from: the local server, or the demo. */
export interface Source {
	snapshot: UsageSnapshot | null;
	connection: Connection;
	retry: () => void;
	/** Fresh numbers now; the Re-read button is left out without it. */
	refresh?: () => void;
	refreshing: boolean;
	tokens: Partial<Record<ToolId, readonly TokenRow[]>>;
	/**
	 * The current time (Unix seconds) when the source keeps its own clock,
	 * like the demo; otherwise the real time, updated every 30 s.
	 */
	now?: number;
	/** Where each tool's numbers come from, for the detail view (the demo's). */
	sources?: Partial<Record<ToolId, ReactNode>>;
	/** The connection states are acted out (the demo). */
	simulated?: boolean;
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

/** The theme switch's choice: applied to the page and remembered. */
function useTheme(
	setup: ThemeSetup,
): [ThemePreference, (theme: ThemePreference) => void] {
	const [theme, setTheme] = useState(() => loadTheme(browserStorage(), setup));
	useEffect(() => {
		applyTheme(document.documentElement, theme);
	}, [theme]);
	const change = (next: ThemePreference) => {
		saveTheme(browserStorage(), next, setup);
		setTheme(next);
	};
	return [theme, change];
}

/**
 * The whole page for one source of data. `titleNote` is added to the tab
 * title in brackets, e.g. `(demo)`. `themeSetup` says where the theme is saved
 * and the theme when none is (the same as given to `mount`).
 */
export function Dashboard({
	source,
	titleNote,
	themeSetup = APP_THEME,
}: {
	source: Source;
	titleNote?: string;
	themeSetup?: ThemeSetup;
}) {
	const realNow = useNow(source.snapshot, source.now === undefined);
	const now = source.now ?? realNow;
	const [view, open, back] = useHashView();
	const [theme, setTheme] = useTheme(themeSetup);
	const limits = tabTitle(
		source.snapshot === null ? null : toolsAt(source.snapshot, now),
	);
	const title = titleNote === undefined ? limits : `${limits} (${titleNote})`;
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
			refreshing={source.refreshing}
			{...(source.refresh === undefined ? {} : { onRefresh: source.refresh })}
			{...(source.sources === undefined ? {} : { sources: source.sources })}
			simulated={source.simulated ?? false}
		/>
	);
}

/** The dashboard fed by the local server's live updates. */
export function LiveApp({ url = "/api/events" }: { url?: string }) {
	return <Dashboard source={useLiveSource(url)} />;
}
