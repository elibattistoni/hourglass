/**
 * The dashboard with fake data, for the static demo build (`--mode demo`).
 * A banner says it's a demo, picks a scenario and pauses the demo clock.
 * Nothing connects anywhere: the connection states are acted out here.
 */
import "./demo.css";
import type { Connection } from "@ai-usage-monitor/ui";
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

/** How long an acted-out reconnection attempt runs before it fails. */
export const ATTEMPT_MS = 1500;
/** "Connection lost": the last message arrived this long before. */
const LOST_AGO = 3 * 60;

const nowSeconds = () => Math.floor(Date.now() / 1000);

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
	const clock = startClock(Date.now());
	return { clock, origin: clock.anchor };
};

export function DemoApp() {
	const [id, setId] = useState<ScenarioId>("typical");
	const [story, setStory] = useState(newStory);
	const [realMs, setRealMs] = useState(() => Date.now());
	// When a fixed scenario's data was made (real Unix seconds).
	const [madeAt, setMadeAt] = useState(nowSeconds);
	const typical = id === "typical";
	const retries = useFailingRetries(id === "lost");
	const slow = useSlow(id === "connecting");

	useEffect(() => {
		if (!typical || !story.clock.playing) return;
		const timer = setInterval(() => setRealMs(Date.now()), DEMO_TICK_MS);
		return () => clearInterval(timer);
	}, [typical, story.clock.playing]);

	const demoNow = clockNow(story.clock, realMs);
	const data = useMemo(
		() =>
			typical ? typicalDay(demoNow, story.origin) : scenario(id).data(madeAt),
		[typical, demoNow, story.origin, id, madeAt],
	);

	let connection: Connection = LIVE;
	if (id === "connecting") connection = { state: "connecting", slow };
	if (id === "lost") {
		connection = {
			state: "disconnected",
			lastMessageAt: madeAt - LOST_AGO,
			retryAt: retries.retryAt,
		};
	}

	const source: Source = {
		snapshot: data?.snapshot ?? null,
		connection,
		retry: retries.retryNow,
		// The fake data made again for the current time.
		refresh: () => {
			setRealMs(Date.now());
			setMadeAt(nowSeconds());
		},
		refreshing: false,
		tokens: data?.tokens ?? {},
		...(typical ? { now: demoNow } : {}),
	};

	const choose = (next: ScenarioId) => {
		setId(next);
		setMadeAt(nowSeconds());
		setRealMs(Date.now());
		retries.reset();
		// "Typical day" starts its story again from the beginning.
		if (next === "typical") setStory(newStory());
	};
	const toggle = () => {
		const ms = Date.now();
		setRealMs(ms);
		setStory((s) => ({ ...s, clock: togglePlaying(s.clock, ms) }));
	};

	return (
		<>
			<aside className="demo-bar" aria-label="Demo">
				<p>
					<strong className="demo-tag">Demo</strong> Fake data, not anyone’s
					real usage.
					{typical && ` Time runs ${SPEED}× faster.`}
				</p>
				<div className="demo-controls">
					{typical && (
						<button type="button" onClick={toggle}>
							{story.clock.playing ? "Pause" : "Play"}
						</button>
					)}
					<label>
						Scenario{" "}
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
					</label>
				</div>
			</aside>
			<Dashboard source={source} titleNote="demo" />
		</>
	);
}
