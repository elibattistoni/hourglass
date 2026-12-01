import { sampleSnapshot } from "@ai-usage-monitor/ui/samples";
import type { EventSourceLike } from "../src/stream";

/** A controllable stand-in for the browser's `EventSource`. */
export class FakeSource implements EventSourceLike {
	static readonly CONNECTING = 0;
	static readonly OPEN = 1;
	static readonly CLOSED = 2;
	static created: FakeSource[] = [];

	readyState = FakeSource.CONNECTING;
	onerror: ((event: Event) => void) | null = null;
	closed = false;
	private readonly listeners: ((event: MessageEvent) => void)[] = [];

	constructor(readonly url: string) {
		FakeSource.created.push(this);
	}

	static latest(): FakeSource {
		const last = FakeSource.created.at(-1);
		if (last === undefined) throw new Error("no EventSource created");
		return last;
	}

	addEventListener(_type: "usage", listener: (event: MessageEvent) => void) {
		this.listeners.push(listener);
	}

	close() {
		this.closed = true;
		this.readyState = FakeSource.CLOSED;
	}

	/** The server sends a `usage` message. */
	send(data: string) {
		this.readyState = FakeSource.OPEN;
		const event = new MessageEvent("usage", { data });
		for (const listener of this.listeners) listener(event);
	}

	/** The connection drops; `giveUp` as after an error status (CLOSED). */
	fail(giveUp: boolean) {
		this.readyState = giveUp ? FakeSource.CLOSED : FakeSource.CONNECTING;
		this.onerror?.(new Event("error"));
	}
}

/** A `usage` message in the server's format. */
export function usageMessage(
	...args: Parameters<typeof sampleSnapshot>
): string {
	const s = sampleSnapshot(...args);
	return JSON.stringify({
		generatedAt: s.generatedAt,
		tools: {
			claude: { usage: s.tools.claude, glance: null },
			codex: { usage: s.tools.codex, glance: null },
		},
	});
}
