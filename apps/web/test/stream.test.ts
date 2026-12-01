import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	REFRESH_TIMEOUT_MS,
	RETRY_DELAYS_MS,
	SLOW_AFTER_MS,
	type StreamEnv,
	UsageStream,
} from "../src/stream";
import { FakeSource, usageMessage } from "./fakes";

const START_MS = 1_796_000_000_000;

function env(): StreamEnv {
	return {
		open: (url) => new FakeSource(url),
		now: () => Date.now(),
		setTimeout: (callback, ms) => setTimeout(callback, ms),
		clearTimeout: (timer) => clearTimeout(timer as number),
	};
}

function started() {
	const stream = new UsageStream("/api/events", env());
	const changes = vi.fn();
	stream.subscribe(changes);
	stream.start();
	return { stream, changes };
}

beforeEach(() => {
	FakeSource.created = [];
	vi.useFakeTimers();
	vi.setSystemTime(START_MS);
});
afterEach(() => {
	vi.useRealTimers();
});

describe("UsageStream", () => {
	it("connects to the URL and is connecting until the first message", () => {
		const { stream } = started();
		expect(FakeSource.created.map((s) => s.url)).toEqual(["/api/events"]);
		expect(stream.getState()).toEqual({
			snapshot: null,
			connection: { state: "connecting", slow: false },
			refreshing: false,
		});
	});

	it("goes live with the first message's data", () => {
		const { stream, changes } = started();
		FakeSource.latest().send(usageMessage());
		const state = stream.getState();
		expect(state.connection).toEqual({ state: "live" });
		expect(state.snapshot?.tools.codex.state).toBe("ok");
		expect(changes).toHaveBeenCalled();
	});

	it("ignores a malformed message and keeps the last good data", () => {
		const { stream } = started();
		const source = FakeSource.latest();
		source.send(usageMessage());
		const good = stream.getState().snapshot;
		source.send("{ not json");
		source.send(JSON.stringify({ generatedAt: 1 }));
		expect(stream.getState().snapshot).toBe(good);
	});

	it("keeps the last good data when a message has an impossible reset time", () => {
		const { stream } = started();
		const source = FakeSource.latest();
		source.send(usageMessage());
		const good = stream.getState().snapshot;
		const bad = JSON.parse(usageMessage());
		bad.tools.claude.usage.windows.fiveHour.resetsAt = -1e20;
		source.send(JSON.stringify(bad));
		expect(stream.getState().snapshot).toBe(good);
		expect(stream.getState().snapshot?.tools.claude).toMatchObject({
			windows: { fiveHour: { state: "ok", usedPercent: 9 } },
		});
	});

	it("suggests starting the server after 10 s without data", () => {
		const { stream } = started();
		vi.advanceTimersByTime(SLOW_AFTER_MS - 1);
		expect(stream.getState().connection).toEqual({
			state: "connecting",
			slow: false,
		});
		vi.advanceTimersByTime(1);
		expect(stream.getState().connection).toEqual({
			state: "connecting",
			slow: true,
		});
	});

	it("never turns slow once data has arrived", () => {
		const { stream } = started();
		FakeSource.latest().send(usageMessage());
		vi.advanceTimersByTime(SLOW_AFTER_MS * 2);
		expect(stream.getState().connection).toEqual({ state: "live" });
	});

	it("is disconnected while the browser retries by itself, without a second source", () => {
		const { stream } = started();
		const source = FakeSource.latest();
		vi.advanceTimersByTime(5000);
		source.send(usageMessage());
		vi.advanceTimersByTime(60_000);
		source.fail(false);
		expect(stream.getState().connection).toEqual({
			state: "disconnected",
			lastMessageAt: (START_MS + 5000) / 1000,
			retryAt: null,
		});
		vi.advanceTimersByTime(60_000);
		expect(FakeSource.created).toHaveLength(1);
		source.send(usageMessage());
		expect(stream.getState().connection).toEqual({ state: "live" });
	});

	it("creates a new source after 1, 2, 4, 8, 16 and 30 s (the cap) once it closes", () => {
		const { stream } = started();
		FakeSource.latest().send(usageMessage());
		const waits: number[] = [];
		for (let i = 0; i < 8; i++) {
			const before = FakeSource.created.length;
			const failedAt = Date.now();
			FakeSource.latest().fail(true);
			const state = stream.getState().connection;
			if (state.state !== "disconnected")
				throw new Error("expected disconnected");
			const wait = (state.retryAt ?? 0) - failedAt;
			waits.push(wait);
			vi.advanceTimersByTime(wait - 1);
			expect(FakeSource.created).toHaveLength(before);
			vi.advanceTimersByTime(1);
			expect(FakeSource.created).toHaveLength(before + 1);
			// While the new attempt runs there is no countdown.
			expect(stream.getState().connection).toMatchObject({ retryAt: null });
		}
		expect(waits).toEqual([...RETRY_DELAYS_MS, 30_000, 30_000]);
	});

	it("starts again from 1 s after a message arrives", () => {
		const { stream } = started();
		FakeSource.latest().send(usageMessage());
		for (let i = 0; i < 3; i++) {
			FakeSource.latest().fail(true);
			vi.runOnlyPendingTimers();
		}
		FakeSource.latest().send(usageMessage());
		const failedAt = Date.now();
		FakeSource.latest().fail(true);
		expect(stream.getState().connection).toMatchObject({
			retryAt: failedAt + 1000,
		});
	});

	it("stays connecting (no banner) when it fails before any data", () => {
		const { stream } = started();
		FakeSource.latest().fail(true);
		expect(stream.getState().connection).toEqual({
			state: "connecting",
			slow: false,
		});
		vi.advanceTimersByTime(1000);
		expect(FakeSource.created).toHaveLength(2);
	});

	it("Retry now connects at once and cancels the pending attempt", () => {
		const { stream } = started();
		FakeSource.latest().send(usageMessage());
		for (let i = 0; i < 4; i++) {
			FakeSource.latest().fail(true);
			vi.runOnlyPendingTimers();
		}
		FakeSource.latest().fail(true); // next attempt in 16 s
		const before = FakeSource.created.length;
		stream.retryNow();
		expect(FakeSource.created).toHaveLength(before + 1);
		expect(stream.getState().connection).toMatchObject({
			state: "disconnected",
			retryAt: null,
		});
		vi.advanceTimersByTime(60_000);
		expect(FakeSource.created).toHaveLength(before + 1);
	});

	it("Retry now closes a source the browser is still retrying", () => {
		const { stream } = started();
		const first = FakeSource.latest();
		first.send(usageMessage());
		first.fail(false);
		stream.retryNow();
		expect(first.closed).toBe(true);
		expect(FakeSource.created).toHaveLength(2);
	});

	it("ignores events from a source it has replaced", () => {
		const { stream } = started();
		const first = FakeSource.latest();
		first.send(usageMessage());
		stream.retryNow();
		first.fail(true);
		expect(stream.getState().connection).toEqual({ state: "live" });
		first.send(usageMessage("no-source", "no-source"));
		expect(stream.getState().snapshot?.tools.claude.state).toBe("ok");
	});

	it("stop closes the source and cancels every timer; start works again", () => {
		const { stream } = started();
		const first = FakeSource.latest();
		stream.stop();
		expect(first.closed).toBe(true);
		vi.advanceTimersByTime(SLOW_AFTER_MS * 2);
		expect(stream.getState().connection).toEqual({
			state: "connecting",
			slow: false,
		});
		stream.start();
		expect(FakeSource.created).toHaveLength(2);
		FakeSource.latest().send(usageMessage());
		FakeSource.latest().fail(true);
		stream.stop();
		vi.advanceTimersByTime(60_000);
		expect(FakeSource.created).toHaveLength(2);
	});

	it("refresh reconnects at once, staying live, and is refreshing until the next message", () => {
		const { stream } = started();
		const first = FakeSource.latest();
		first.send(usageMessage());
		stream.refresh();
		expect(first.closed).toBe(true);
		expect(FakeSource.created).toHaveLength(2);
		expect(stream.getState()).toMatchObject({
			refreshing: true,
			connection: { state: "live" },
		});
		FakeSource.latest().send(usageMessage("claudeStale", "codexLow"));
		expect(stream.getState().refreshing).toBe(false);
		expect(stream.getState().snapshot?.tools.claude.state).toBe("stale");
	});

	it("stops refreshing when the attempt fails, with or without data", () => {
		const { stream } = started();
		stream.refresh();
		FakeSource.latest().fail(true);
		expect(stream.getState()).toMatchObject({
			refreshing: false,
			connection: { state: "connecting" },
		});
		vi.runOnlyPendingTimers();
		FakeSource.latest().send(usageMessage());
		stream.refresh();
		FakeSource.latest().fail(false);
		expect(stream.getState()).toMatchObject({
			refreshing: false,
			connection: { state: "disconnected" },
		});
	});

	it("stops refreshing after a while when the server stays silent", () => {
		// The server keeps a stream open when a read fails, and a malformed
		// message is ignored: neither ends the attempt (Codex review, PR #8).
		const { stream } = started();
		FakeSource.latest().send(usageMessage());
		stream.refresh();
		FakeSource.latest().send("{ not json");
		vi.advanceTimersByTime(REFRESH_TIMEOUT_MS - 1);
		expect(stream.getState().refreshing).toBe(true);
		vi.advanceTimersByTime(1);
		expect(stream.getState()).toMatchObject({
			refreshing: false,
			connection: { state: "live" },
		});
	});

	it("a refresh started while another is pending gets its own full wait", () => {
		const { stream } = started();
		FakeSource.latest().send(usageMessage());
		stream.refresh(); // first, never answered
		vi.advanceTimersByTime(REFRESH_TIMEOUT_MS - 1000);
		stream.refresh(); // second, while the first is still pending
		vi.advanceTimersByTime(1000); // the first one's deadline
		expect(stream.getState().refreshing).toBe(true);
		vi.advanceTimersByTime(REFRESH_TIMEOUT_MS - 1001);
		expect(stream.getState().refreshing).toBe(true);
		vi.advanceTimersByTime(1); // the second one's deadline
		expect(stream.getState().refreshing).toBe(false);
	});

	it("stop ends a pending refresh", () => {
		const { stream } = started();
		FakeSource.latest().send(usageMessage());
		stream.refresh();
		stream.stop();
		expect(stream.getState().refreshing).toBe(false);
	});

	it("a refresh started by a listener on a failed one still times out", () => {
		// The error handler used to clear the timer after notifying listeners,
		// cancelling the new refresh's timer (Codex review, PR #8).
		const { stream } = started();
		FakeSource.latest().send(usageMessage());
		stream.refresh();
		let retried = false;
		stream.subscribe(() => {
			const { connection } = stream.getState();
			if (!retried && connection.state === "disconnected") {
				retried = true;
				stream.refresh();
			}
		});
		FakeSource.latest().fail(true);
		expect(retried).toBe(true);
		expect(stream.getState().refreshing).toBe(true);
		vi.advanceTimersByTime(REFRESH_TIMEOUT_MS);
		expect(stream.getState().refreshing).toBe(false);
	});

	it("stops notifying an unsubscribed listener", () => {
		const { changes, stream } = started();
		const unsubscribe = stream.subscribe(changes);
		unsubscribe();
		changes.mockClear();
		FakeSource.latest().send(usageMessage());
		expect(changes).not.toHaveBeenCalled();
	});
});
