/** The connection to the data source: header status and the lost banner. */
import { useEffect, useState } from "react";
import { calendarTime, clockTime } from "./format";

/**
 * - `connecting`: no data yet. `slow` after 10 s without any.
 * - `live`: connected, messages arriving (the data itself can be old: each
 *   tool shows its capture time).
 * - `disconnected`: the connection dropped after data had arrived.
 *   `lastMessageAt` (Unix seconds) is when the shown numbers arrived;
 *   `retryAt` (epoch ms) when the next attempt starts, `null` while one is
 *   running.
 */
export type Connection =
	| { state: "connecting"; slow: boolean }
	| { state: "live" }
	| { state: "disconnected"; lastMessageAt: number; retryAt: number | null };

/** Whole seconds until `retryAt`, ticking every second. */
function useSecondsUntil(retryAt: number | null): number | null {
	const [nowMs, setNowMs] = useState(() => Date.now());
	useEffect(() => {
		if (retryAt === null) return;
		setNowMs(Date.now());
		const timer = setInterval(() => setNowMs(Date.now()), 1000);
		return () => clearInterval(timer);
	}, [retryAt]);
	if (retryAt === null) return null;
	return Math.max(0, Math.ceil((retryAt - nowMs) / 1000));
}

/**
 * `Live`, `Connecting…` or `Reconnecting in 8 s · Retry now`. Only the state
 * word is a live region, so screen readers announce a change of state but not
 * the countdown.
 */
export function ConnectionStatus({
	connection,
	onRetry,
}: {
	connection: Connection;
	onRetry: () => void;
}) {
	const retryAt =
		connection.state === "disconnected" ? connection.retryAt : null;
	const seconds = useSecondsUntil(retryAt);
	const tone =
		connection.state === "live"
			? "conn"
			: connection.state === "connecting"
				? "conn conn-wait"
				: "conn conn-off";
	const word =
		connection.state === "live"
			? "Connected"
			: connection.state === "connecting"
				? "Connecting…"
				: "Reconnecting";
	return (
		<span className={tone}>
			<span className="dot" aria-hidden="true" />
			<span>
				<span role="status">{word}</span>
				{connection.state === "disconnected" && (
					<>
						{seconds !== null && seconds > 0 ? ` in ${seconds} s` : "…"}
						{" · "}
						<button className="linkbtn" type="button" onClick={onRetry}>
							Retry now
						</button>
					</>
				)}
			</span>
		</span>
	);
}

/** When the shown numbers arrived: `13:14`, or with the day if not today. */
function arrivedAt(t: number, now: number): string {
	const text = calendarTime(t, now);
	return text.startsWith("today, ") ? clockTime(t) : text;
}

/**
 * **Lost connection** to the local server. Last local update: **13:14**.
 * That is when this page last heard from the server, not when the tool
 * captured the numbers (each card shows that).
 */
export function LostBanner({
	lastMessageAt,
	now,
}: {
	lastMessageAt: number;
	now: number;
}) {
	return (
		<div className="banner" role="status">
			<strong>Lost connection</strong> to the local server. Last local update:{" "}
			<strong>{arrivedAt(lastMessageAt, now)}</strong>.
		</div>
	);
}
