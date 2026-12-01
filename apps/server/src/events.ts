import type { ServerResponse } from "node:http";

/** Sent once per connection: how long the browser waits before reconnecting. */
const RETRY_MS = 3000;

/**
 * A stream with more than this still waiting to be sent has stopped reading
 * (each message is about 1.5 KB). It is closed instead of buffering forever;
 * a real page reconnects on its own.
 */
export const MAX_PENDING_BYTES = 64 * 1024;

/**
 * Server-sent events (`text/event-stream`): the page keeps one GET request
 * open and the server writes an `event: usage` message whenever the numbers
 * may have changed. The browser's `EventSource` reconnects on its own.
 */
export class EventHub {
	readonly #clients = new Set<ServerResponse>();
	readonly #maxClients: number;

	constructor(maxClients: number) {
		this.#maxClients = maxClients;
	}

	get size(): number {
		return this.#clients.size;
	}

	/**
	 * Starts the stream on `res` and keeps it until the client disconnects.
	 * Returns `false` (and answers 503) when too many streams are open, so a
	 * runaway page can't hold an unlimited number of connections.
	 */
	add(res: ServerResponse, headers: Record<string, string>): boolean {
		if (this.#clients.size >= this.#maxClients) {
			res.writeHead(503, {
				...headers,
				"Content-Type": "text/plain; charset=utf-8",
				"Retry-After": "10",
			});
			res.end("Too many open event streams\n");
			return false;
		}
		res.writeHead(200, {
			...headers,
			"Content-Type": "text/event-stream; charset=utf-8",
			"Cache-Control": "no-store",
			Connection: "keep-alive",
		});
		res.write(`retry: ${RETRY_MS}\n\n`);
		this.#clients.add(res);
		res.on("close", () => {
			this.#clients.delete(res);
		});
		return true;
	}

	/** Sends `data` as JSON in one `event` message to `res`, or to every client. */
	send(event: string, data: unknown, res?: ServerResponse): void {
		// JSON.stringify never emits a raw newline, so the message stays on one
		// `data:` line and can't be split into a forged second message.
		const message = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
		for (const client of res === undefined ? this.#clients : [res]) {
			if (client.writableEnded) continue;
			if (client.writableLength > MAX_PENDING_BYTES) {
				client.destroy();
				this.#clients.delete(client);
				continue;
			}
			client.write(message);
		}
	}

	/** Ends every stream, e.g. on shutdown. */
	closeAll(): void {
		for (const client of this.#clients) client.end();
		this.#clients.clear();
	}
}
