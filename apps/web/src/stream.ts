/**
 * The live connection to the local server's `/api/events`. Keeps the last
 * snapshot and the connection state, and reconnects (docs/ui-design.md,
 * "States").
 *
 * `EventSource` retries a dropped connection by itself, but gives up for good
 * after an error status (e.g. 503 at the server's stream limit). Then
 * `readyState` is `CLOSED` and this creates a new one after 1 s, then 2, 4, 8,
 * 16 and 30 s (the cap), and starts again from 1 s after a message arrives.
 */
import {
	type Connection,
	parseUsageMessage,
	type UsageSnapshot,
} from "@ai-usage-monitor/ui";

export interface StreamState {
	snapshot: UsageSnapshot | null;
	connection: Connection;
	/** A refresh asked for fresh numbers that haven't arrived yet. */
	refreshing: boolean;
}

/** The part of `EventSource` this uses. */
export interface EventSourceLike {
	readonly readyState: number;
	onerror: ((event: Event) => void) | null;
	addEventListener(
		type: "usage",
		listener: (event: MessageEvent) => void,
	): void;
	close(): void;
}

/** The browser APIs this uses, so tests can pass fakes. */
export interface StreamEnv {
	open(url: string): EventSourceLike;
	/** Epoch milliseconds. */
	now(): number;
	setTimeout(callback: () => void, ms: number): unknown;
	clearTimeout(timer: unknown): void;
}

export const RETRY_DELAYS_MS = [1000, 2000, 4000, 8000, 16000, 30000];
/** After this long without any data, the page suggests starting the server. */
export const SLOW_AFTER_MS = 10_000;
/**
 * A refresh stops waiting after this long: the server keeps a stream open
 * when a read fails, and a malformed message is ignored, so neither would end
 * it. The numbers stay as they were; their capture time shows they are old.
 */
export const REFRESH_TIMEOUT_MS = 10_000;
/** `EventSource.CLOSED`. */
const CLOSED = 2;

const browserEnv: StreamEnv = {
	open: (url) => new EventSource(url),
	now: () => Date.now(),
	setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
	clearTimeout: (timer) =>
		globalThis.clearTimeout(timer as ReturnType<typeof setTimeout>),
};

export class UsageStream {
	private state: StreamState = {
		snapshot: null,
		connection: { state: "connecting", slow: false },
		refreshing: false,
	};
	private readonly listeners = new Set<() => void>();
	private source: EventSourceLike | null = null;
	private retryTimer: unknown = null;
	private slowTimer: unknown = null;
	private refreshTimer: unknown = null;
	/** Failed attempts since the last message; picks the next delay. */
	private failures = 0;
	/** When the last message arrived (Unix seconds). */
	private lastMessageAt = 0;

	constructor(
		private readonly url: string,
		private readonly env: StreamEnv = browserEnv,
	) {}

	/** Connects. Safe to call again after `stop`. */
	start(): void {
		this.stop();
		if (this.state.snapshot === null) {
			// Cleared when the first message arrives.
			this.slowTimer = this.env.setTimeout(() => {
				this.slowTimer = null;
				this.update({ connection: { state: "connecting", slow: true } });
			}, SLOW_AFTER_MS);
		}
		this.connect();
	}

	/** Closes the connection and cancels pending timers. */
	stop(): void {
		this.clearRetry();
		if (this.slowTimer !== null) {
			this.env.clearTimeout(this.slowTimer);
			this.slowTimer = null;
		}
		this.source?.close();
		this.source = null;
		this.endRefresh();
	}

	/** Connects now instead of waiting for the next attempt. */
	retryNow = (): void => {
		this.clearRetry();
		this.connect();
	};

	/**
	 * Fresh numbers now: a new connection makes the server read the sources
	 * again and send them at once. `refreshing` is true until they arrive (or
	 * the attempt fails).
	 */
	refresh = (): void => {
		this.clearRefreshTimer();
		this.refreshTimer = this.env.setTimeout(() => {
			this.refreshTimer = null;
			this.endRefresh();
		}, REFRESH_TIMEOUT_MS);
		this.update({ refreshing: true });
		this.retryNow();
	};

	subscribe = (listener: () => void): (() => void) => {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	};

	getState = (): StreamState => this.state;

	private connect(): void {
		this.source?.close();
		const source = this.env.open(this.url);
		this.source = source;
		// Events from a source replaced since are ignored.
		source.addEventListener("usage", (event) => {
			if (this.source === source) this.onMessage(event.data);
		});
		source.onerror = () => {
			if (this.source === source) this.onError(source);
		};
		const { connection } = this.state;
		if (connection.state === "disconnected" && connection.retryAt !== null) {
			this.update({ connection: { ...connection, retryAt: null } });
		}
	}

	private onMessage(data: unknown): void {
		// A malformed message never replaces good data.
		const snapshot = typeof data === "string" ? parseUsageMessage(data) : null;
		if (snapshot === null) return;
		this.failures = 0;
		this.lastMessageAt = Math.floor(this.env.now() / 1000);
		if (this.slowTimer !== null) {
			this.env.clearTimeout(this.slowTimer);
			this.slowTimer = null;
		}
		this.clearRefreshTimer();
		this.update({ snapshot, connection: { state: "live" }, refreshing: false });
	}

	private onError(source: EventSourceLike): void {
		let retryAt: number | null = null;
		// Still CONNECTING means the browser retries by itself.
		if (source.readyState === CLOSED) {
			this.source = null;
			const delay =
				RETRY_DELAYS_MS[Math.min(this.failures, RETRY_DELAYS_MS.length - 1)] ??
				1000;
			this.failures += 1;
			retryAt = this.env.now() + delay;
			this.clearRetry();
			this.retryTimer = this.env.setTimeout(() => {
				this.retryTimer = null;
				this.connect();
			}, delay);
		}
		if (this.state.snapshot === null) {
			// Stays "connecting".
			this.endRefresh();
			return;
		}
		// Before notifying: a listener may start a new refresh, whose timer
		// must survive.
		this.clearRefreshTimer();
		this.update({
			connection: {
				state: "disconnected",
				lastMessageAt: this.lastMessageAt,
				retryAt,
			},
			refreshing: false,
		});
	}

	/** Stops waiting for a refresh's answer. */
	private endRefresh(): void {
		this.clearRefreshTimer();
		if (this.state.refreshing) this.update({ refreshing: false });
	}

	private clearRefreshTimer(): void {
		if (this.refreshTimer !== null) {
			this.env.clearTimeout(this.refreshTimer);
			this.refreshTimer = null;
		}
	}

	private clearRetry(): void {
		if (this.retryTimer !== null) {
			this.env.clearTimeout(this.retryTimer);
			this.retryTimer = null;
		}
	}

	private update(change: Partial<StreamState>): void {
		this.state = { ...this.state, ...change };
		for (const listener of this.listeners) listener();
	}
}
