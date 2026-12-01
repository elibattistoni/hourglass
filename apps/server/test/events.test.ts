import { EventEmitter } from "node:events";
import type { ServerResponse } from "node:http";
import { describe, expect, it } from "vitest";
import { EventHub, MAX_PENDING_BYTES } from "../src/events.js";

/** A response whose client may have stopped reading (pending bytes pile up). */
class FakeResponse extends EventEmitter {
	written: string[] = [];
	writableLength = 0;
	writableEnded = false;
	destroyed = false;
	reading = true;

	writeHead() {
		return this;
	}
	write(chunk: string) {
		this.written.push(chunk);
		if (!this.reading) this.writableLength += chunk.length;
		return true;
	}
	end() {
		this.writableEnded = true;
	}
	destroy() {
		this.destroyed = true;
		this.emit("close");
	}
}

function fake(): FakeResponse & ServerResponse {
	return new FakeResponse() as FakeResponse & ServerResponse;
}

describe("EventHub", () => {
	it("sends each message to every open stream", () => {
		const hub = new EventHub(4);
		const a = fake();
		const b = fake();
		hub.add(a, {});
		hub.add(b, {});
		hub.send("usage", { n: 1 });
		expect(a.written.at(-1)).toBe('event: usage\ndata: {"n":1}\n\n');
		expect(b.written.at(-1)).toBe('event: usage\ndata: {"n":1}\n\n');
	});

	it("closes a stream that stopped reading, and keeps the others", () => {
		const hub = new EventHub(4);
		const stuck = fake();
		const live = fake();
		hub.add(stuck, {});
		hub.add(live, {});
		stuck.reading = false;
		const big = "x".repeat(MAX_PENDING_BYTES / 4);
		for (let i = 0; i < 10; i++) hub.send("usage", big);
		expect(stuck.destroyed).toBe(true);
		expect(stuck.written.join("").length).toBeLessThan(MAX_PENDING_BYTES * 2);
		expect(live.destroyed).toBe(false);
		expect(live.written).toHaveLength(11); // retry line + 10 messages
		expect(hub.size).toBe(1);
	});

	it("forgets a stream when the client disconnects", () => {
		const hub = new EventHub(4);
		const res = fake();
		hub.add(res, {});
		res.emit("close");
		expect(hub.size).toBe(0);
	});
});
