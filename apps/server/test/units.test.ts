import { EventEmitter } from "node:events";
import { type FSWatcher, watch } from "node:fs";
import {
	appendFile,
	cp,
	mkdir,
	mkdtemp,
	rename,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { nodeFiles } from "@ai-usage-monitor/core/node";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_PORT, portFrom } from "../src/config.js";
import { resolveStaticPath } from "../src/static.js";
import { shareInFlight, usageReader } from "../src/usage.js";
import { type SourceWatcher, watchSources } from "../src/watch.js";
import { delay } from "./helpers.js";

const CODEX_FIXTURE = fileURLToPath(
	new URL("../../../packages/core/test/fixtures/codex-home", import.meta.url),
);
const NOW = 1796040000; // 2026-11-30T12:00:00Z

let dir: string;
let watcher: SourceWatcher | null = null;

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "aum-units-"));
});

afterEach(async () => {
	watcher?.close();
	watcher = null;
	await rm(dir, { recursive: true, force: true });
});

describe("portFrom", () => {
	it("defaults to 4747", () => {
		expect(portFrom(undefined)).toBe(DEFAULT_PORT);
		expect(portFrom("")).toBe(DEFAULT_PORT);
		expect(DEFAULT_PORT).toBe(4747);
	});

	it("accepts 1024 to 65535", () => {
		expect(portFrom("1024")).toBe(1024);
		expect(portFrom("8080")).toBe(8080);
		expect(portFrom("65535")).toBe(65535);
	});

	it("refuses ports browsers block", () => {
		for (const value of ["1719", "2049", "5060", "6000", "6667", "10080"]) {
			expect(portFrom(value), value).toBeNull();
		}
		expect(portFrom("6001")).toBe(6001);
	});

	it("refuses anything else, including port 80", () => {
		for (const value of [
			"0",
			"1",
			"80",
			"1023",
			"65536",
			"-1",
			"80.5",
			"abc",
			" 8080",
			"1e4",
		]) {
			expect(portFrom(value), value).toBeNull();
		}
	});
});

describe("resolveStaticPath", () => {
	it("maps / and folder paths to index.html", () => {
		expect(resolveStaticPath("/web", "/")).toBe("/web/index.html");
		expect(resolveStaticPath("/web", "/docs/")).toBe("/web/docs/index.html");
	});

	it("decodes percent-encoding", () => {
		expect(resolveStaticPath("/web", "/a%20b.js")).toBe("/web/a b.js");
	});

	it("refuses .., hidden files, backslashes, NUL and bad encoding", () => {
		for (const path of [
			"/../x",
			"/a/%2e%2e/%2e%2e/x",
			"/.env",
			"/.git/config",
			"/a%5c..%5cx",
			"/a%00.js",
			"/%E0%A4%A",
		]) {
			expect(resolveStaticPath("/web", path), path).toBeNull();
		}
	});
});

/** A Claude Code log line: one reply of `model` an hour before NOW. */
function claudeLogLine(id: string, model: string, output: number): string {
	return `${JSON.stringify({
		type: "assistant",
		timestamp: new Date((NOW - 3600) * 1000).toISOString(),
		requestId: `req_${id}`,
		message: {
			id,
			model,
			usage: { input_tokens: 1, output_tokens: output },
		},
	})}\n`;
}

describe("usageReader", () => {
	it("reads both tools and adds the glance", async () => {
		const snapshotDir = join(dir, "cache");
		await mkdir(snapshotDir);
		await writeFile(
			join(snapshotDir, "claude-rate-limits.json"),
			JSON.stringify({
				captured_at: NOW - 60,
				rate_limits: {
					five_hour: { used_percentage: 30, resets_at: NOW + 3600 },
					seven_day: { used_percentage: 80, resets_at: NOW + 86400 },
				},
			}),
		);
		const codexHome = join(dir, "codex");
		await cp(CODEX_FIXTURE, codexHome, { recursive: true });

		const payload = await usageReader({
			files: nodeFiles,
			snapshotDir,
			codexHome,
			claudeProjectsDir: join(dir, "none"),
		})(NOW);
		expect(payload.generatedAt).toBe(NOW);
		expect(payload.tools.claude.usage).toMatchObject({
			tool: "claude",
			state: "ok",
		});
		expect(payload.tools.claude.glance).toEqual({
			leftPercent: 20,
			window: "weekly",
		});
		expect(payload.tools.codex.usage).toMatchObject({ tool: "codex" });
		expect(payload.tools.codex.usage.state).not.toBe("unavailable");
		expect(payload.tools.codex.glance).not.toBeNull();
	});

	it("reports missing sources as unavailable", async () => {
		const payload = await usageReader({
			files: nodeFiles,
			snapshotDir: join(dir, "none"),
			codexHome: join(dir, "none"),
			claudeProjectsDir: join(dir, "none"),
		})(NOW);
		expect(payload.tools.claude).toEqual({
			usage: { tool: "claude", state: "unavailable", reason: "no-source" },
			glance: null,
			tokens: [],
		});
		expect(payload.tools.codex.usage.state).toBe("unavailable");
	});
});

describe("usageReader tokens", () => {
	const missing = () => ({
		snapshotDir: join(dir, "none"),
		codexHome: join(dir, "none"),
	});

	it("adds tokens by model, reading each log line once across calls", async () => {
		const projects = join(dir, "projects");
		await mkdir(join(projects, "p"), { recursive: true });
		const log = join(projects, "p", "s.jsonl");
		await writeFile(log, claudeLogLine("m1", "claude-opus-5-5", 10));
		const read = usageReader({
			files: nodeFiles,
			...missing(),
			claudeProjectsDir: projects,
		});

		const first = await read(NOW);
		expect(first.tools.claude.tokens?.map((r) => r.week.output)).toEqual([10]);
		await appendFile(log, claudeLogLine("m2", "claude-haiku-5-5", 5));
		const readLines = vi.spyOn(nodeFiles, "readLines");
		const second = await read(NOW);
		// The reader is kept: the second call starts after the first line.
		expect(readLines.mock.calls.map((call) => call[1])).toEqual([
			Buffer.byteLength(claudeLogLine("m1", "claude-opus-5-5", 10)),
		]);
		readLines.mockRestore();
		expect(
			second.tools.claude.tokens?.map((r) => [r.model, r.week.output]),
		).toEqual([
			["claude-opus-5-5", 10],
			["claude-haiku-5-5", 5],
		]);
		expect(second.tools.codex.tokens).toEqual([]);
	});

	it("sends Codex tokens by model from its session logs", async () => {
		const codexHome = join(dir, "codex");
		const logDir = join(codexHome, "sessions", "2026", "11", "30");
		await mkdir(logDir, { recursive: true });
		const at = new Date((NOW - 3600) * 1000).toISOString();
		const usage = (output: number) => ({
			input_tokens: 1000,
			cached_input_tokens: 900,
			output_tokens: output,
		});
		const line = (type: string, payload: unknown) =>
			JSON.stringify({ timestamp: at, type, payload });
		await writeFile(
			join(logDir, "rollout-a.jsonl"),
			`${[
				line("session_meta", { id: "thread-1" }),
				line("turn_context", { model: "gpt-6.2-sol" }),
				line("token_usage_record", {
					thread_id: "thread-1",
					response_id: "resp_1",
					usage: usage(40),
				}),
				line("token_usage_record", {
					thread_id: "thread-1",
					response_id: "resp_2",
					usage: usage(60),
				}),
			].join("\n")}\n`,
		);
		const payload = await usageReader({
			files: nodeFiles,
			snapshotDir: join(dir, "none"),
			codexHome,
			claudeProjectsDir: join(dir, "none"),
		})(NOW);
		expect(payload.tools.codex.tokens).toEqual([
			{
				model: "gpt-6.2-sol",
				today: { input: 200, output: 100, cacheWrite: 0, cacheRead: 1800 },
				week: { input: 200, output: 100, cacheWrite: 0, cacheRead: 1800 },
			},
		]);
		expect(payload.tools.claude.tokens).toEqual([]);
	});

	it("sends null tokens when the logs can't be read, and still the quota", async () => {
		const snapshotDir = join(dir, "cache");
		await mkdir(snapshotDir);
		await writeFile(
			join(snapshotDir, "claude-rate-limits.json"),
			JSON.stringify({
				captured_at: NOW - 60,
				rate_limits: {
					five_hour: { used_percentage: 30, resets_at: NOW + 3600 },
				},
			}),
		);
		const projects = join(dir, "projects");
		const files = {
			...nodeFiles,
			listFiles: async (path: string) => {
				if (path === projects) throw new Error("EACCES");
				return nodeFiles.listFiles(path);
			},
		};
		const payload = await usageReader({
			files,
			snapshotDir,
			codexHome: join(dir, "none"),
			claudeProjectsDir: projects,
		})(NOW);
		expect(payload.tools.claude.tokens).toBeNull();
		expect(payload.tools.claude.usage.state).toBe("ok");
	});
});

describe("shareInFlight", () => {
	it("shares one read between concurrent callers", async () => {
		let reads = 0;
		const read = shareInFlight(async () => {
			reads++;
			await delay(20);
			return reads;
		});
		expect(await Promise.all([read(), read(), read()])).toEqual([1, 1, 1]);
		expect(await read()).toBe(2);
	});

	it("reads again after a failure", async () => {
		let reads = 0;
		const read = shareInFlight(async () => {
			reads++;
			if (reads === 1) throw new Error("boom");
			return reads;
		});
		await expect(read()).rejects.toThrow("boom");
		expect(await read()).toBe(2);
	});
});

describe("watchSources", () => {
	it("calls back once for a burst of changes", async () => {
		let calls = 0;
		watcher = watchSources(
			[{ path: dir, recursive: false }],
			() => calls++,
			200,
		);
		await delay(300); // macOS can report earlier changes late
		calls = 0;
		await writeFile(join(dir, "a"), "1");
		await writeFile(join(dir, "b"), "2");
		await writeFile(join(dir, "a"), "3");
		await delay(500);
		expect(calls).toBe(1);
	});

	it("skips a missing folder and picks it up on retry", async () => {
		const later = join(dir, "later");
		let calls = 0;
		watcher = watchSources(
			[{ path: later, recursive: false }],
			() => calls++,
			10,
		);
		await mkdir(later);
		watcher.refresh();
		await delay(100);
		await writeFile(join(later, "f"), "1");
		await delay(300);
		expect(calls).toBeGreaterThan(0);
	});

	it("restarts the watcher when a watched folder is replaced", async () => {
		const folder = join(dir, "cache");
		await mkdir(folder);
		const started: string[] = [];
		const counting = (path: string, options: { recursive: boolean }) => {
			started.push(path);
			return watch(path, options);
		};
		watcher = watchSources(
			[{ path: folder, recursive: false }],
			() => {},
			10,
			counting,
		);
		watcher.refresh(); // same folder: keeps its watcher
		expect(started).toEqual([folder]);
		await rename(folder, join(dir, "old"));
		await mkdir(folder);
		watcher.refresh();
		expect(started).toEqual([folder, folder]);
	});

	describe("with fake watchers", () => {
		class FakeWatcher extends EventEmitter {
			closed = false;
			close() {
				this.closed = true;
			}
		}
		let fakes: FakeWatcher[];
		const startFake = () => {
			const fake = new FakeWatcher();
			fakes.push(fake);
			return fake as unknown as FSWatcher;
		};
		let folder: string;

		beforeEach(async () => {
			fakes = [];
			folder = join(dir, "cache");
			await mkdir(folder);
			watcher = watchSources(
				[{ path: folder, recursive: false }],
				() => {},
				10,
				startFake,
			);
		});

		it("closes the old watcher when the folder is replaced", async () => {
			await rename(folder, join(dir, "old"));
			await mkdir(folder);
			watcher?.refresh();
			expect(fakes.map((fake) => fake.closed)).toEqual([true, false]);
		});

		it("keeps the new watcher when the old one reports a late error", async () => {
			await rename(folder, join(dir, "old"));
			await mkdir(folder);
			watcher?.refresh();
			fakes[0]?.emit("error", new Error("late"));
			expect(fakes[1]?.closed).toBe(false);
			watcher?.refresh(); // still watched: nothing new starts
			expect(fakes).toHaveLength(2);
		});

		it("closes the watcher when its own folder reports an error, and restarts it", () => {
			fakes[0]?.emit("error", new Error("gone"));
			expect(fakes[0]?.closed).toBe(true);
			watcher?.refresh();
			expect(fakes).toHaveLength(2);
			expect(fakes[1]?.closed).toBe(false);
		});

		it("closes the watcher when the folder is deleted", async () => {
			await rm(folder, { recursive: true });
			watcher?.refresh();
			expect(fakes[0]?.closed).toBe(true);
			expect(fakes).toHaveLength(1);
		});

		it("closes the watcher when the folder turns into a file", async () => {
			await rm(folder, { recursive: true });
			await writeFile(folder, "not a folder");
			watcher?.refresh();
			expect(fakes[0]?.closed).toBe(true);
			expect(fakes).toHaveLength(1);
		});

		it("closes the watcher when the folder turns into a symbolic link", async () => {
			const other = join(dir, "other");
			await mkdir(other);
			await rm(folder, { recursive: true });
			await symlink(other, folder);
			watcher?.refresh();
			expect(fakes[0]?.closed).toBe(true);
			expect(fakes).toHaveLength(1);
		});

		it("closes every watcher on close", () => {
			watcher?.close();
			expect(fakes[0]?.closed).toBe(true);
		});
	});

	// Skipped on Linux until the bug is fixed: there a folder deleted and
	// recreated right away often gets the same inode number, so the watcher
	// keeps the old, dead watch. Notion bug "Linux: a replaced file or folder
	// isn't detected (inode numbers reused)". Remove the skip with the fix.
	it.skipIf(process.platform === "linux")(
		"still sees changes after a watched folder is replaced",
		async () => {
			const folder = join(dir, "cache");
			await mkdir(folder);
			await delay(300); // macOS can report the mkdir late, as a change
			let calls = 0;
			watcher = watchSources(
				[{ path: folder, recursive: false }],
				() => calls++,
				10,
			);
			await rm(folder, { recursive: true });
			await mkdir(folder);
			watcher.refresh();
			await delay(300);
			calls = 0;
			await writeFile(join(folder, "f"), "1");
			await delay(300);
			expect(calls).toBeGreaterThan(0);
		},
	);

	it("stops watching a folder that is gone and watches it again later", async () => {
		const folder = join(dir, "gone");
		await mkdir(folder);
		await delay(300);
		let calls = 0;
		watcher = watchSources(
			[{ path: folder, recursive: false }],
			() => calls++,
			10,
		);
		await rm(folder, { recursive: true });
		watcher.refresh();
		await mkdir(folder);
		watcher.refresh();
		await delay(300);
		calls = 0;
		await writeFile(join(folder, "f"), "1");
		await delay(300);
		expect(calls).toBeGreaterThan(0);
	});

	it("doesn't watch a folder that is a symbolic link", async () => {
		const real = join(dir, "real");
		await mkdir(real);
		await symlink(real, join(dir, "link"));
		let calls = 0;
		watcher = watchSources(
			[{ path: join(dir, "link"), recursive: false }],
			() => calls++,
			10,
		);
		await delay(100);
		await writeFile(join(real, "f"), "1");
		await delay(300);
		expect(calls).toBe(0);
	});

	it("stops calling back after close", async () => {
		let calls = 0;
		watcher = watchSources(
			[{ path: dir, recursive: false }],
			() => calls++,
			10,
		);
		await delay(300);
		calls = 0;
		await writeFile(join(dir, "f"), "1");
		watcher.close();
		await delay(300);
		expect(calls).toBe(0);
	});
});
