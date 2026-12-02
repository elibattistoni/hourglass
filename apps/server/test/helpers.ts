import { connect } from "node:net";
import type { UsagePayload } from "../src/usage.js";

export interface RawResponse {
	status: number;
	headers: Record<string, string>;
	body: string;
	/** The whole response as received: status line, every header, body. */
	raw: string;
}

/**
 * Sends a raw HTTP/1.1 request, so tests control the request line and the
 * Host header exactly (fetch normalizes both).
 */
export function rawRequest(
	port: number,
	requestLine: string,
	headers: Record<string, string>,
): Promise<RawResponse> {
	return new Promise((resolve, reject) => {
		const socket = connect(port, "127.0.0.1");
		let data = "";
		socket.setEncoding("utf8");
		socket.on("data", (chunk) => {
			data += chunk;
		});
		socket.on("error", reject);
		socket.on("end", () => {
			const [head = "", ...rest] = data.split("\r\n\r\n");
			const [statusLine = "", ...headerLines] = head.split("\r\n");
			const parsed: Record<string, string> = {};
			for (const line of headerLines) {
				const at = line.indexOf(":");
				parsed[line.slice(0, at).toLowerCase()] = line.slice(at + 1).trim();
			}
			resolve({
				status: Number(statusLine.split(" ")[1]),
				headers: parsed,
				body: rest.join("\r\n\r\n"),
				raw: data,
			});
		});
		const lines = Object.entries({ ...headers, Connection: "close" }).map(
			([name, value]) => `${name}: ${value}`,
		);
		socket.write(`${requestLine}\r\n${lines.join("\r\n")}\r\n\r\n`);
	});
}

/** GET (or another method) with the right Host header. */
export function request(
	port: number,
	path: string,
	method = "GET",
	host = `127.0.0.1:${port}`,
): Promise<RawResponse> {
	return rawRequest(port, `${method} ${path} HTTP/1.1`, { Host: host });
}

export interface EventStream {
	status: number;
	/** Resolves with the next `usage` message's data. */
	next(): Promise<unknown>;
	close(): void;
}

/** Opens `/api/events` and collects `usage` messages. */
export async function openEvents(port: number): Promise<EventStream> {
	const controller = new AbortController();
	const response = await fetch(`http://127.0.0.1:${port}/api/events`, {
		signal: controller.signal,
	});
	// A browser's EventSource rejects any other type, so the tests must too.
	// Only the MIME type itself counts, without parameters like charset.
	const type = response.headers.get("content-type") ?? "";
	const essence = type.split(";")[0]?.trim().toLowerCase();
	if (response.status === 200 && essence !== "text/event-stream") {
		controller.abort();
		throw new Error(`event stream served as ${type}`);
	}
	const queue: unknown[] = [];
	const waiters: ((value: unknown) => void)[] = [];
	if (response.body !== null && response.status === 200) {
		const reader = response.body
			.pipeThrough(new TextDecoderStream())
			.getReader();
		void (async () => {
			let buffer = "";
			try {
				for (;;) {
					const { value, done } = await reader.read();
					if (done) return;
					buffer += value;
					let end = buffer.indexOf("\n\n");
					while (end !== -1) {
						const message = buffer.slice(0, end);
						buffer = buffer.slice(end + 2);
						const data = message
							.split("\n")
							.find((line) => line.startsWith("data: "));
						if (message.includes("event: usage") && data !== undefined) {
							const parsed: unknown = JSON.parse(data.slice(6));
							const waiter = waiters.shift();
							if (waiter === undefined) queue.push(parsed);
							else waiter(parsed);
						}
						end = buffer.indexOf("\n\n");
					}
				}
			} catch {
				// Aborted by close().
			}
		})();
	}
	return {
		status: response.status,
		next: () =>
			queue.length > 0
				? Promise.resolve(queue.shift())
				: new Promise((resolve) => waiters.push(resolve)),
		close: () => controller.abort(),
	};
}

/** A payload whose `generatedAt` tells tests which read produced it. */
export function fakePayload(generatedAt: number): UsagePayload {
	return {
		generatedAt,
		tools: {
			claude: {
				usage: { tool: "claude", state: "unavailable", reason: "no-source" },
				glance: null,
				tokens: [],
			},
			codex: {
				usage: { tool: "codex", state: "unavailable", reason: "no-source" },
				glance: null,
				tokens: [],
			},
		},
	};
}

/** Resolves after `ms` milliseconds. */
export function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Rejects if `promise` takes longer than `ms`. */
export function within<T>(promise: Promise<T>, ms: number): Promise<T> {
	return Promise.race([
		promise,
		delay(ms).then(() => {
			throw new Error(`timed out after ${ms} ms`);
		}),
	]);
}
