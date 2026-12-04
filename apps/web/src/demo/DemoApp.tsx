/**
 * The dashboard with fake data, for the static demo build (`--mode demo`).
 * A banner says it's a demo, picks a scenario and pauses the demo clock.
 * Nothing connects anywhere: the connection states are acted out here.
 */
import "./demo.css";
import {
	type Connection,
	clockTime,
	type ThemePreference,
} from "@ai-usage-monitor/ui";
import { useEffect, useMemo, useState } from "react";
import { Dashboard, type Source } from "../App";
import { RETRY_DELAYS_MS, SLOW_AFTER_MS } from "../stream";
import {
	clockNow,
	DEMO_TICK_MS,
	type DemoClock,
	SPEED,
	startClock,
	togglePlaying,
} from "./clock";
import { SCENARIOS, type ScenarioId, scenario, typicalDay } from "./data";

const LIVE: Connection = { state: "live" };

/**
 * The demo opens in dark, continuing the dark product page that links to it;
 * the theme switch still offers System, Light and Dark.
 */
export const DEMO_THEME: ThemePreference = "dark";

/** How long an acted-out reconnection attempt runs before it fails. */
export const ATTEMPT_MS = 1500;
/** "Connection lost": the last message arrived this long before. */
const LOST_AGO = 3 * 60;
/** How often a fixed scenario checks whether a midnight has passed. */
const CHECK_MS = 60_000;

const nowSeconds = () => Math.floor(Date.now() / 1000);
/** Monotonic ms for the demo clock (see clock.ts). */
const monoNow = () => performance.now();

/** The detail view's "Source" line: says the numbers are made up. */
const DEMO_SOURCES = {
	claude: (
		<>
			<strong>Made up by this demo</strong>, in your browser. The real app reads
			them from Claude Code’s status line, on your computer.
		</>
	),
	codex: (
		<>
			<strong>Made up by this demo</strong>, in your browser. The real app reads
			them from Codex’s session logs, on your computer.
		</>
	),
};

/** The local midnight after Unix seconds `t`, in ms. */
function nextMidnight(t: number): number {
	const next = new Date(t * 1000);
	next.setHours(24, 0, 0, 0);
	return next.getTime();
}

/** The demo clock's time, e.g. `Thu 14:32`. */
export function demoTime(t: number): string {
	const day = new Date(t * 1000).toLocaleDateString("en-GB", {
		weekday: "short",
	});
	return `${day} ${clockTime(t)}`;
}

/** 16 px line icons, like the app's (packages/ui ThemeSwitch.tsx). */
function Icon({ path }: { path: string }) {
	return (
		<svg
			className="icon"
			viewBox="0 0 16 16"
			aria-hidden="true"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.5"
			strokeLinecap="round"
			strokeLinejoin="round"
		>
			<path d={path} />
		</svg>
	);
}

const PAUSE_ICON = "M5.75 3.5v9M10.25 3.5v9";
const PLAY_ICON = "M5 3.25v9.5L12.5 8Z";
const CHEVRON_ICON = "M4.5 6.25 8 9.75l3.5-3.5";

/**
 * "Connection lost": attempts that keep failing, with the live app's waits
 * between them (1, 2, 4… s). `retryAt` is `null` while one runs.
 */
function useFailingRetries(active: boolean) {
	const [retryAt, setRetryAt] = useState<number | null>(null);
	const [failures, setFailures] = useState(0);
	useEffect(() => {
		if (!active) return;
		if (retryAt === null) {
			const timer = setTimeout(() => {
				const delay =
					RETRY_DELAYS_MS[Math.min(failures, RETRY_DELAYS_MS.length - 1)] ??
					1000;
				setFailures(failures + 1);
				setRetryAt(Date.now() + delay);
			}, ATTEMPT_MS);
			return () => clearTimeout(timer);
		}
		const timer = setTimeout(
			() => setRetryAt(null),
			Math.max(0, retryAt - Date.now()),
		);
		return () => clearTimeout(timer);
	}, [active, retryAt, failures]);
	const reset = () => {
		setRetryAt(null);
		setFailures(0);
	};
	return { retryAt, retryNow: () => setRetryAt(null), reset };
}

/** "Connecting": the hint to start the server appears after 10 s. */
function useSlow(active: boolean): boolean {
	const [slow, setSlow] = useState(false);
	useEffect(() => {
		setSlow(false);
		if (!active) return;
		const timer = setTimeout(() => setSlow(true), SLOW_AFTER_MS);
		return () => clearTimeout(timer);
	}, [active]);
	return slow;
}

interface Story {
	clock: DemoClock;
	/** Demo time the story started at. */
	origin: number;
}

const newStory = (): Story => {
	const clock = startClock(Date.now(), monoNow());
	return { clock, origin: clock.anchor };
};

export function DemoApp() {
	const [id, setId] = useState<ScenarioId>("typical");
	const [story, setStory] = useState(newStory);
	const [monoMs, setMonoMs] = useState(monoNow);
	// When a fixed scenario's data was made (real Unix seconds).
	const [madeAt, setMadeAt] = useState(nowSeconds);
	const typical = id === "typical";
	const retries = useFailingRetries(id === "lost");
	const slow = useSlow(id === "connecting");

	// A connected fixed scenario gets new data at local midnight, as a new
	// message would bring in the real app: today's tokens start again.
	// Connection lost stays as it was, like the real app while disconnected.
	// A timer for a tab that stays awake; browsers pause timers while the
	// computer sleeps, so a check on showing or focusing the tab, and every
	// minute, catches a midnight slept through.
	useEffect(() => {
		if (typical || id === "lost" || id === "connecting") return;
		const midnight = nextMidnight(madeAt);
		const check = () => {
			if (Date.now() >= midnight) setMadeAt(nowSeconds());
		};
		const timer = setTimeout(check, Math.max(0, midnight - Date.now()));
		const every = setInterval(check, CHECK_MS);
		document.addEventListener("visibilitychange", check);
		window.addEventListener("focus", check);
		return () => {
			clearTimeout(timer);
			clearInterval(every);
			document.removeEventListener("visibilitychange", check);
			window.removeEventListener("focus", check);
		};
	}, [typical, id, madeAt]);

	useEffect(() => {
		if (!typical || !story.clock.playing) return;
		const timer = setInterval(() => setMonoMs(monoNow()), DEMO_TICK_MS);
		return () => clearInterval(timer);
	}, [typical, story.clock.playing]);

	const demoNow = clockNow(story.clock, monoMs);
	// Connection lost: the data as it was when the last message arrived.
	const lastMessageAt = madeAt - LOST_AGO;
	const data = useMemo(
		() =>
			typical
				? typicalDay(demoNow, story.origin)
				: scenario(id).data(id === "lost" ? lastMessageAt : madeAt),
		[typical, demoNow, story.origin, id, madeAt, lastMessageAt],
	);

	let connection: Connection = LIVE;
	if (id === "connecting") connection = { state: "connecting", slow };
	if (id === "lost") {
		connection = {
			state: "disconnected",
			lastMessageAt,
			retryAt: retries.retryAt,
		};
	}

	// No Re-read button: there are no local files to read again.
	const source: Source = {
		snapshot: data?.snapshot ?? null,
		connection,
		retry: retries.retryNow,
		refreshing: false,
		tokens: data?.tokens ?? {},
		sources: DEMO_SOURCES,
		simulated: true,
		...(typical ? { now: demoNow } : {}),
	};

	const choose = (next: ScenarioId) => {
		setId(next);
		setMadeAt(nowSeconds());
		setMonoMs(monoNow());
		retries.reset();
		// "Typical day" starts its story again from the beginning.
		if (next === "typical") setStory(newStory());
	};
	const toggle = () => {
		const ms = monoNow();
		setMonoMs(ms);
		setStory((s) => ({ ...s, clock: togglePlaying(s.clock, ms) }));
	};

	return (
		<>
			<aside className="demo-bar" aria-label="Demo">
				<div className="demo-inner">
					<p className="demo-note">
						<span className="demo-tag">Demo</span>
						<span>Fake data, not anyone’s real usage.</span>
					</p>
					<div className="demo-controls">
						{typical && (
							<div className="demo-clock">
								<button
									type="button"
									className="demo-play"
									aria-label={story.clock.playing ? "Pause" : "Play"}
									data-label={story.clock.playing ? "Pause" : "Play"}
									onClick={toggle}
								>
									<Icon path={story.clock.playing ? PAUSE_ICON : PLAY_ICON} />
								</button>
								<span className="demo-time">
									<span className="demo-muted">Demo time</span>{" "}
									<b>{demoTime(demoNow)}</b>
								</span>
								<span className="demo-speed">{SPEED}× speed</span>
							</div>
						)}
						<label className="demo-scenario">
							<span className="demo-muted">Scenario</span>
							<span className="demo-select">
								<select
									value={id}
									onChange={(e) => choose(e.target.value as ScenarioId)}
								>
									{SCENARIOS.map((s) => (
										<option key={s.id} value={s.id}>
											{s.label}
										</option>
									))}
								</select>
								<Icon path={CHEVRON_ICON} />
							</span>
						</label>
					</div>
				</div>
			</aside>
			<Dashboard source={source} titleNote="demo" defaultTheme={DEMO_THEME} />
		</>
	);
}
