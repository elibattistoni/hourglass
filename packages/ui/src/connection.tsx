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
 * `Connected`, `Connecting…` or `Reconnecting in 8 s · Retry now`. Not a live
 * region: changes are announced by `ConnectionAnnouncer`, without the
 * countdown.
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
				<span>{word}</span>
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
	simulated = false,
}: {
	lastMessageAt: number;
	now: number;
	/** Acted out by the demo: says so in the message itself. */
	simulated?: boolean;
}) {
	return (
		<div className="banner">
			{simulated && SIMULATED}
			<strong>Lost connection</strong> to the local server. Last local update:{" "}
			<strong>{arrivedAt(lastMessageAt, now)}</strong>.
		</div>
	);
}

/**
 * The prefix for connection messages the demo acts out, so each one makes
 * sense on its own (e.g. read out by a screen reader), apart from the demo
 * banner.
 */
const SIMULATED = "Simulated: ";

/**
 * What screen readers hear when the connection changes: fixed sentences,
 * marked as simulated in the demo.
 */
export function announcement(
	connection: Connection,
	simulated = false,
): string {
	const text = baseAnnouncement(connection);
	return simulated && text !== "" ? `${SIMULATED}${text}` : text;
}

function baseAnnouncement(connection: Connection): string {
	switch (connection.state) {
		case "connecting":
			return connection.slow ? "Still connecting. Is the server running?" : "";
		case "live":
			return "Connected.";
		case "disconnected":
			return "Lost connection to the local server. Showing the last numbers.";
	}
}

/**
 * One live region for the connection, present from the first render in both
 * views, so a change is announced (a region added already filled often
 * isn't). It holds no times or countdowns, so nothing is re-announced as
 * they tick or as the day changes.
 */
export function ConnectionAnnouncer({
	connection,
	simulated = false,
}: {
	connection: Connection;
	simulated?: boolean;
}) {
	return (
		<div className="sr-only" role="status">
			{announcement(connection, simulated)}
		</div>
	);
}

/** After 10 s without data: how to start the server (both views). */
export function SlowHint({
	command,
	simulated = false,
}: {
	command: string;
	simulated?: boolean;
}) {
	return (
		<p className="hint slow-hint">
			{simulated && SIMULATED}Still connecting. Is the server running?{" "}
			<code>{command}</code>
		</p>
	);
}
