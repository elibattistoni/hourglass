import { describe, expect, it } from "vitest";
import { serialRunner } from "../src/serial.js";

/** A promise the test settles by hand. */
function deferred() {
	let resolve!: () => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<void>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

/** A task whose runs the test finishes one by one. */
function controlledTask() {
	const runs: ReturnType<typeof deferred>[] = [];
	return {
		runs,
		task: () => {
			const run = deferred();
			runs.push(run);
			return run.promise;
		},
	};
}

describe("serialRunner", () => {
	it("runs once per trigger when triggers don't overlap", async () => {
		const { runs, task } = controlledTask();
		const trigger = serialRunner(task, () => {});
		const first = trigger();
		runs[0]?.resolve();
		await first;
		const second = trigger();
		runs[1]?.resolve();
		await second;
		expect(runs).toHaveLength(2);
	});

	it("queues exactly one more run for triggers during a run", async () => {
		const { runs, task } = controlledTask();
		const trigger = serialRunner(task, () => {});
		const first = trigger();
		await trigger();
		await trigger();
		expect(runs).toHaveLength(1); // never two at once
		runs[0]?.resolve();
		await Promise.resolve();
		await Promise.resolve();
		expect(runs).toHaveLength(2);
		runs[1]?.resolve();
		await first;
		expect(runs).toHaveLength(2);
	});

	it("still runs the queued run when the current one fails", async () => {
		const { runs, task } = controlledTask();
		const errors: unknown[] = [];
		const trigger = serialRunner(task, (error) => errors.push(error));
		const first = trigger();
		await trigger(); // queued while the first run is pending
		runs[0]?.reject(new Error("read failed"));
		await Promise.resolve();
		await Promise.resolve();
		expect(runs).toHaveLength(2);
		runs[1]?.resolve();
		await first;
		expect(errors).toEqual([new Error("read failed")]);
	});

	it("doesn't get stuck when reporting the error throws", async () => {
		const { runs, task } = controlledTask();
		const trigger = serialRunner(task, () => {
			throw new Error("logger broke");
		});
		const first = trigger();
		runs[0]?.reject(new Error("read failed"));
		await expect(first).resolves.toBeUndefined();
		const second = trigger();
		expect(runs).toHaveLength(2);
		runs[1]?.resolve();
		await second;
	});
});
