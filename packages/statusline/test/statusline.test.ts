import { execFileSync } from "node:child_process";
import {
	chmod,
	link as link_,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rm,
	stat,
	symlink,
	utimes,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeSnapshot } from "../src/snapshot.js";
import {
	formatStatusLine,
	lastReplyTime,
	runStatusLine,
	statusLineMain,
} from "../src/statusline.js";

/** Unix seconds for a local time, so reset times print the same in any time zone. */
const localTime = (month: number, day: number, h: number) =>
	new Date(2026, month - 1, day, h).getTime() / 1000;

const NOW = localTime(11, 30, 12); // Mon 30 Nov 2026, 12:00
const FIVE_HOUR_RESET = localTime(11, 30, 15); // 15:00
const WEEKLY_RESET = localTime(12, 4, 9); // Fri 4 Dec, 09:00
const FILE = "claude-rate-limits.json";

function input(rateLimits?: unknown, displayName: unknown = "Opus"): string {
	return JSON.stringify({
		session_id: "secret-session-id",
		transcript_path: "/home/u/.claude/projects/p/s.jsonl",
		cwd: "/home/u/private-project",
		model: { id: "claude-opus-5-5", display_name: displayName },
		...(rateLimits === undefined ? {} : { rate_limits: rateLimits }),
	});
}

/** `input(rateLimits)` with the session's effort level set to `high`. */
function inputWithEffort(rateLimits?: unknown): string {
	return JSON.stringify({
		...JSON.parse(input(rateLimits)),
		effort: { level: "high" },
	});
}

const BOTH = {
	five_hour: { used_percentage: 23.5, resets_at: FIVE_HOUR_RESET },
	seven_day: { used_percentage: 41.2, resets_at: WEEKLY_RESET },
	spend_limit: { used_percentage: 62.8, used_usd: 314.12, limit_usd: 500 },
};

describe("formatStatusLine", () => {
	it("shows the model and how much of each window is used, rounded up", () => {
		expect(formatStatusLine(JSON.parse(input(BOTH)), NOW)).toBe(
			"Opus · 5h 24% used, resets 15:00 · 7d 42% used, resets Fri 09:00",
		);
	});

	it("shows only the windows that are present", () => {
		const limits = { seven_day: BOTH.seven_day };
		expect(formatStatusLine(JSON.parse(input(limits)), NOW)).toBe(
			"Opus · 7d 42% used, resets Fri 09:00",
		);
	});

	it("shows only the model before the first reply", () => {
		expect(formatStatusLine(JSON.parse(input()), NOW)).toBe("Opus");
	});

	it("shows a window whose reset time has passed as unused", () => {
		const limits = { five_hour: { used_percentage: 95, resets_at: NOW - 1 } };
		expect(formatStatusLine(JSON.parse(input(limits)), NOW)).toBe(
			"Opus · 5h 0% used",
		);
	});

	it("leaves the reset time out when it's unknown", () => {
		const limits = {
			five_hour: { used_percentage: 23.5, resets_at: null },
			seven_day: { used_percentage: 41.2 },
		};
		expect(formatStatusLine(JSON.parse(input(limits)), NOW)).toBe(
			"Opus · 5h 24% used · 7d 42% used",
		);
	});

	it.each([
		["a reset later today", NOW + 4 * 3600 + 45 * 60, "16:45"],
		["a reset tomorrow, under 24 hours away", NOW + 23 * 3600, "11:00"],
		["a reset 24 hours away, with the weekday", NOW + 86_400, "Tue 12:00"],
		["a reset 5 days away", NOW + 5 * 86_400 + 4 * 3600, "Sat 16:00"],
		["a reset 6 days away, with the date", NOW + 6 * 86_400, "Sun 6 Dec 12:00"],
	])("shows %s", (_, resetsAt, shown) => {
		const limits = {
			seven_day: { used_percentage: 41.2, resets_at: resetsAt },
		};
		expect(formatStatusLine(JSON.parse(input(limits)), NOW)).toBe(
			`Opus · 7d 42% used, resets ${shown}`,
		);
	});

	it("clamps percentages outside 0–100", () => {
		const limits = {
			five_hour: { used_percentage: 130, resets_at: FIVE_HOUR_RESET },
			seven_day: { used_percentage: -5, resets_at: WEEKLY_RESET },
		};
		expect(formatStatusLine(JSON.parse(input(limits)), NOW)).toBe(
			"Opus · 5h 100% used, resets 15:00 · 7d 0% used, resets Fri 09:00",
		);
	});

	it("strips escape sequences and bidi controls from the model name", () => {
		const name = "\u001b[31mOpus\u001b]8;;http://x\u0007‮";
		expect(formatStatusLine(JSON.parse(input(undefined, name)), NOW)).toBe(
			"[31mOpus]8;;http://x",
		);
	});

	it("caps the model name at 40 characters", () => {
		expect(
			formatStatusLine(JSON.parse(input(undefined, "x".repeat(100))), NOW),
		).toBe("x".repeat(40));
	});

	it.each([
		[
			"no model",
			{ rate_limits: { seven_day: BOTH.seven_day } },
			"7d 42% used, resets Fri 09:00",
		],
		["a non-string name", JSON.parse(input(undefined, 42)), ""],
		["a non-object payload", "Opus", ""],
		["a null payload", null, ""],
	])("handles %s", (_, payload, expected) => {
		expect(formatStatusLine(payload, NOW)).toBe(expected);
	});

	function withEffort(effort: unknown, rateLimits?: unknown): unknown {
		return { ...JSON.parse(input(rateLimits)), effort };
	}

	it("shows the effort level after the model", () => {
		expect(formatStatusLine(withEffort({ level: "high" }, BOTH), NOW)).toBe(
			"Opus · high · 5h 24% used, resets 15:00 · 7d 42% used, resets Fri 09:00",
		);
	});

	it.each(["low", "medium", "high", "xhigh", "max"])(
		"shows the %s level",
		(level) => {
			expect(formatStatusLine(withEffort({ level }), NOW)).toBe(
				`Opus · ${level}`,
			);
		},
	);

	it("shows the effort level when there is no model name", () => {
		const payload = { effort: { level: "max" } };
		expect(formatStatusLine(payload, NOW)).toBe("max");
	});

	it.each([
		["no effort field", undefined],
		["a null effort", null],
		["an effort that is not an object", "high"],
		["no level", {}],
		["a non-string level", { level: 3 }],
		["an unknown level", { level: "extreme" }],
		["a level in another case", { level: "HIGH" }],
		["a level with an escape sequence", { level: "\u001b[31mhigh" }],
	])("leaves the effort out for %s", (_, effort) => {
		expect(formatStatusLine(withEffort(effort, BOTH), NOW)).toBe(
			"Opus · 5h 24% used, resets 15:00 · 7d 42% used, resets Fri 09:00",
		);
	});
});

describe("runStatusLine", () => {
	let root: string;
	let dir: string;
	beforeEach(async () => {
		root = await mkdtemp(join(tmpdir(), "aum-statusline-"));
		dir = join(root, ".cache", "ai-usage-monitor");
	});
	afterEach(async () => {
		await rm(root, { recursive: true, force: true });
	});

	const snapshot = async () =>
		JSON.parse(await readFile(join(dir, FILE), "utf8")) as unknown;

	it("saves numbers only, nothing else from the payload", async () => {
		const result = await runStatusLine(inputWithEffort(BOTH), dir, NOW);
		expect(result).toEqual({
			line: "Opus · high · 5h 24% used, resets 15:00 · 7d 42% used, resets Fri 09:00",
			saveError: null,
		});
		const text = await readFile(join(dir, FILE), "utf8");
		expect(JSON.parse(text)).toEqual({
			captured_at: NOW,
			rate_limits: {
				five_hour: { used_percentage: 23.5, resets_at: FIVE_HOUR_RESET },
				seven_day: { used_percentage: 41.2, resets_at: WEEKLY_RESET },
			},
		});
		for (const leak of [
			"secret",
			"private",
			"Opus",
			"usd",
			"spend",
			"62.8",
			"effort",
			"high",
		]) {
			expect(text).not.toContain(leak);
		}
	});

	it("creates the folder 0700 and the file 0600", async () => {
		await runStatusLine(input(BOTH), dir, NOW);
		expect((await stat(dir)).mode & 0o777).toBe(0o700);
		expect((await stat(join(dir, FILE))).mode & 0o777).toBe(0o600);
	});

	it("tightens an existing folder to 0700", async () => {
		await mkdir(dir, { recursive: true, mode: 0o755 });
		await chmod(dir, 0o755);
		await runStatusLine(input(BOTH), dir, NOW);
		expect((await stat(dir)).mode & 0o777).toBe(0o700);
	});

	it("leaves no temporary file behind", async () => {
		await runStatusLine(input(BOTH), dir, NOW);
		await runStatusLine(input(BOTH), dir, NOW + 10);
		expect(await readdir(dir)).toEqual([FILE]);
	});

	it("writes nothing before the first reply and keeps the last snapshot", async () => {
		await runStatusLine(input(), dir, NOW);
		await expect(stat(dir)).rejects.toThrow();

		await runStatusLine(input(BOTH), dir, NOW);
		const before = await readFile(join(dir, FILE), "utf8");
		const result = await runStatusLine(input(), dir, NOW + 60);
		expect(result).toEqual({ line: "Opus", saveError: null });
		expect(await readFile(join(dir, FILE), "utf8")).toBe(before);
	});

	it("still prints the line when stdin is not JSON", async () => {
		expect(await runStatusLine("not json", dir, NOW)).toEqual({
			line: "",
			saveError: null,
		});
	});

	it("keeps a window Claude Code dropped after its reset", async () => {
		const resetsSoon = { used_percentage: 90, resets_at: NOW + 60 };
		await runStatusLine(
			input({ five_hour: resetsSoon, seven_day: BOTH.seven_day }),
			dir,
			NOW,
		);
		// At the reset time Claude Code reruns the script without that window.
		const result = await runStatusLine(
			input({ seven_day: BOTH.seven_day }),
			dir,
			NOW + 60,
		);
		expect(result).toEqual({
			line: "Opus · 5h 0% used · 7d 42% used, resets Fri 09:00",
			saveError: null,
		});
		expect(await snapshot()).toEqual({
			captured_at: NOW + 60,
			rate_limits: {
				five_hour: { used_percentage: 90, resets_at: NOW + 60 },
				seven_day: { used_percentage: 41.2, resets_at: WEEKLY_RESET },
			},
		});
	});

	it("an idle session's older numbers don't overwrite an active session's", async () => {
		// Active session B saves its latest numbers.
		await runStatusLine(input(BOTH), dir, NOW);
		// Idle session A reruns later with numbers from its own last reply:
		// less weekly usage, and its own 5-hour window already dropped.
		const idle = {
			seven_day: { used_percentage: 30, resets_at: WEEKLY_RESET },
		};
		const result = await runStatusLine(input(idle), dir, NOW + 60);
		expect(result.line).toBe(
			"Opus · 5h 24% used, resets 15:00 · 7d 42% used, resets Fri 09:00",
		);
		expect(await snapshot()).toEqual({
			// Nothing newer arrived, so the data keeps its age.
			captured_at: NOW,
			rate_limits: {
				five_hour: { used_percentage: 23.5, resets_at: FIVE_HOUR_RESET },
				seven_day: { used_percentage: 41.2, resets_at: WEEKLY_RESET },
			},
		});
	});

	it("a new week replaces the old one even with lower usage", async () => {
		await runStatusLine(input(BOTH), dir, NOW);
		const nextWeek = WEEKLY_RESET + 604800;
		const fresh = { seven_day: { used_percentage: 1, resets_at: nextWeek } };
		await runStatusLine(input(fresh), dir, WEEKLY_RESET + 60);
		expect(await snapshot()).toMatchObject({
			rate_limits: { seven_day: { used_percentage: 1, resets_at: nextWeek } },
		});
	});

	describe("dated by each session's last reply (its transcript's time)", () => {
		/** A session transcript last written at `time`. */
		async function transcript(name: string, time: number): Promise<string> {
			const path = join(root, `${name}.jsonl`);
			await writeFile(path, "{}\n");
			await utimes(path, time, time);
			return path;
		}

		function sessionInput(path: string, rateLimits: unknown): string {
			return JSON.stringify({
				...JSON.parse(input(rateLimits)),
				transcript_path: path,
			});
		}

		const week = (used: number) => ({
			seven_day: { used_percentage: used, resets_at: WEEKLY_RESET },
		});

		it("shows a free reset on claude.ai at the next reply", async () => {
			const active = await transcript("active", NOW);
			await runStatusLine(sessionInput(active, week(100)), dir, NOW);
			// The reset keeps the week's reset time; the next reply reports 0%.
			await utimes(active, NOW + 600, NOW + 600);
			const result = await runStatusLine(
				sessionInput(active, week(0)),
				dir,
				NOW + 600,
			);
			expect(result.line).toBe("Opus · 7d 0% used, resets Fri 09:00");
			expect(await snapshot()).toEqual({
				captured_at: NOW + 600,
				rate_limits: {
					seven_day: {
						used_percentage: 0,
						resets_at: WEEKLY_RESET,
						as_of: NOW + 600,
					},
				},
			});
		});

		it("an idle session's numbers from before the reset don't come back", async () => {
			const active = await transcript("active", NOW + 600);
			const idle = await transcript("idle", NOW - 3600);
			await runStatusLine(sessionInput(active, week(3)), dir, NOW + 600);
			const result = await runStatusLine(
				sessionInput(idle, week(100)),
				dir,
				NOW + 700,
			);
			expect(result.line).toBe("Opus · 7d 3% used, resets Fri 09:00");
		});

		it("replaces an undated snapshot from before this change", async () => {
			await runStatusLine(input(week(100)), dir, NOW);
			const active = await transcript("active", NOW + 60);
			const result = await runStatusLine(
				sessionInput(active, week(0)),
				dir,
				NOW + 60,
			);
			expect(result.line).toBe("Opus · 7d 0% used, resets Fri 09:00");
		});

		it("orders two replies within the same second (Codex review, PR #30)", async () => {
			const active = await transcript("active", NOW + 0.2);
			await runStatusLine(sessionInput(active, week(100)), dir, NOW + 1);
			await utimes(active, NOW + 0.8, NOW + 0.8);
			const result = await runStatusLine(
				sessionInput(active, week(0)),
				dir,
				NOW + 1,
			);
			expect(result.line).toBe("Opus · 7d 0% used, resets Fri 09:00");
		});

		it("a reply wins over a saved date from before the clock was set back (Codex review, PR #30)", async () => {
			// Saved while the clock ran 2 minutes fast.
			const active = await transcript("active", NOW + 120);
			await runStatusLine(sessionInput(active, week(100)), dir, NOW + 120);
			// Clock corrected; the next reply, after a free reset, reports 0%.
			await utimes(active, NOW + 10, NOW + 10);
			const result = await runStatusLine(
				sessionInput(active, week(0)),
				dir,
				NOW + 10,
			);
			expect(result.line).toBe("Opus · 7d 0% used, resets Fri 09:00");
		});

		it("an idle session's replay keeps the saved capture time (Codex review, PR #30)", async () => {
			const idle = await transcript("idle", NOW);
			await runStatusLine(sessionInput(idle, week(41)), dir, NOW);
			// Rerun two hours later (e.g. a mode change) with no new reply.
			await runStatusLine(sessionInput(idle, week(41)), dir, NOW + 7200);
			expect(await snapshot()).toMatchObject({ captured_at: NOW });
		});
	});

	it("replaces a symbolic link at the snapshot path instead of writing through it", async () => {
		await mkdir(dir, { recursive: true });
		const target = join(root, "target.txt");
		await writeFile(target, "keep me");
		await symlink(target, join(dir, FILE));
		expect((await runStatusLine(input(BOTH), dir, NOW)).saveError).toBeNull();
		expect(await readFile(target, "utf8")).toBe("keep me");
		expect(await snapshot()).toMatchObject({ captured_at: NOW });
	});

	it("refuses a snapshot folder that is a symbolic link, but still prints", async () => {
		const real = join(root, "elsewhere");
		await mkdir(real);
		await mkdir(join(root, ".cache"));
		await symlink(real, dir);
		const result = await runStatusLine(input(BOTH), dir, NOW);
		expect(result.line).toBe(
			"Opus · 5h 24% used, resets 15:00 · 7d 42% used, resets Fri 09:00",
		);
		expect(result.saveError?.message).toMatch(/symbolic links are refused/);
		expect(await readdir(real)).toEqual([]);
	});
});

describe("writeSnapshot", () => {
	let root: string;
	let dir: string;
	beforeEach(async () => {
		root = await mkdtemp(join(tmpdir(), "aum-snapshot-"));
		dir = join(root, "cache");
	});
	afterEach(async () => {
		await rm(root, { recursive: true, force: true });
	});

	it.runIf(process.platform === "darwin")(
		"gives the file and its folder no ACL, even under a folder that passes one on",
		async () => {
			execFileSync("/bin/chmod", [
				"+a",
				"user:nobody allow list,add_file,delete_child,read,file_inherit,directory_inherit",
				root,
			]);
			await writeSnapshot(dir, "{}\n");
			const path = join(dir, FILE);
			for (const target of [dir, path]) {
				const listing = execFileSync("/bin/ls", ["-led", target], {
					encoding: "utf8",
					env: { LC_ALL: "C" },
				});
				expect(listing.trimEnd().split("\n"), target).toHaveLength(1);
			}
			expect(await readFile(path, "utf8")).toBe("{}\n");
		},
	);

	it.each(["the snapshot folder", "the snapshot"])(
		"keeps the previous snapshot when %s keeps an ACL",
		async (failing) => {
			await writeSnapshot(dir, "old\n");
			const dropAcl = async (_path: string, _handle: unknown, what: string) => {
				if (what === failing) throw new Error(`Can't keep ${what} private`);
			};
			await expect(writeSnapshot(dir, "new\n", { dropAcl })).rejects.toThrow(
				`Can't keep ${failing} private`,
			);
			expect(await readFile(join(dir, FILE), "utf8")).toBe("old\n");
			// The temp file is gone too.
			expect(await readdir(dir)).toEqual([FILE]);
		},
	);

	it("refuses a folder owned by another user", async () => {
		await mkdir(dir, { mode: 0o755 });
		await chmod(dir, 0o755);
		const other = (process.getuid?.() ?? 0) + 1;
		await expect(writeSnapshot(dir, "{}", { uid: other })).rejects.toThrow(
			/belongs to another user/,
		);
		expect(await readdir(dir)).toEqual([]);
		// Refused before touching it: permissions unchanged.
		expect((await stat(dir)).mode & 0o777).toBe(0o755);
	});

	it("replaces the file instead of writing into it", async () => {
		// An in-place write would also change a hard link to the old file; an
		// atomic rename leaves it alone.
		await writeSnapshot(dir, "old\n");
		const link = join(root, "hard-link");
		await link_(join(dir, FILE), link);
		await writeSnapshot(dir, "new\n");
		expect(await readFile(join(dir, FILE), "utf8")).toBe("new\n");
		expect(await readFile(link, "utf8")).toBe("old\n");
	});

	it("removes temp files a cancelled run left behind, but not recent ones", async () => {
		await mkdir(dir, { mode: 0o700 });
		const old = join(dir, `.${FILE}.0123456789abcdef.tmp`);
		const recent = join(dir, `.${FILE}.fedcba9876543210.tmp`);
		const other = join(dir, ".other.0123456789abcdef.tmp");
		for (const path of [old, recent, other]) await writeFile(path, "x");
		// Just above and just below the 60 s cutoff.
		const aged = (seconds: number) => new Date(Date.now() - seconds * 1000);
		await utimes(old, aged(65), aged(65));
		await utimes(recent, aged(55), aged(55));
		await utimes(other, aged(65), aged(65));
		await writeSnapshot(dir, "{}");
		expect((await readdir(dir)).sort()).toEqual(
			[
				`.${FILE}.fedcba9876543210.tmp`,
				".other.0123456789abcdef.tmp",
				FILE,
			].sort(),
		);
	});
});

describe("lastReplyTime", () => {
	let root: string;
	beforeEach(async () => {
		root = await mkdtemp(join(tmpdir(), "aum-transcript-"));
	});
	afterEach(async () => {
		await rm(root, { recursive: true, force: true });
	});

	const withPath = (transcript_path: unknown) => ({ transcript_path });

	async function transcriptAt(time: number): Promise<string> {
		const path = join(root, "s.jsonl");
		await writeFile(path, "{}\n");
		await utimes(path, time, time);
		return path;
	}

	it("is the transcript's last-modified time, with fractions of a second", async () => {
		const path = await transcriptAt(NOW - 30.25);
		expect(await lastReplyTime(withPath(path), NOW)).toBeCloseTo(
			NOW - 30.25,
			3,
		);
	});

	it("keeps a time up to 5 seconds ahead of now as it is", async () => {
		const path = await transcriptAt(NOW + 5);
		expect(await lastReplyTime(withPath(path), NOW)).toBe(NOW + 5);
	});

	it("is unknown more than 5 seconds ahead of now (Codex review, PR #30)", async () => {
		// Clamped to now, every replay of it would look newer than the last;
		// kept, it would beat genuinely newer replies once the clock is fixed.
		const path = await transcriptAt(NOW + 6);
		expect(await lastReplyTime(withPath(path), NOW)).toBeNull();
	});

	it("is unknown when the lookup misses its deadline (Codex review, PR #30)", async () => {
		const never = () => new Promise<never>(() => {});
		const started = Date.now();
		expect(
			await lastReplyTime(withPath("/stuck/s.jsonl"), NOW, {
				stat: never,
				deadlineMs: 20,
			}),
		).toBeNull();
		expect(Date.now() - started).toBeLessThan(1000);
	});

	it.each([
		["no transcript_path", {}],
		["a path that is not a string", withPath(42)],
		["a relative path", withPath("s.jsonl")],
		["a missing file", withPath("/nonexistent/aum/s.jsonl")],
		["no payload", null],
	])("is unknown with %s", async (_, payload) => {
		expect(await lastReplyTime(payload, NOW)).toBeNull();
	});

	it("is unknown for a folder", async () => {
		expect(await lastReplyTime(withPath(root), NOW)).toBeNull();
	});
});

describe("statusLineMain", () => {
	let root: string;
	beforeEach(async () => {
		root = await mkdtemp(join(tmpdir(), "aum-main-"));
	});
	afterEach(async () => {
		await rm(root, { recursive: true, force: true });
	});

	it("prints the line and nothing on stderr when all goes well", async () => {
		const dir = join(root, "cache");
		expect(
			await statusLineMain(async () => inputWithEffort(BOTH), dir, NOW),
		).toEqual({
			stdout:
				"Opus · high · 5h 24% used, resets 15:00 · 7d 42% used, resets Fri 09:00\n",
			stderr: "",
		});
	});

	it("still prints the line when saving fails, and says why on stderr", async () => {
		const notAFolder = join(root, "file");
		await writeFile(notAFolder, "x");
		const out = await statusLineMain(async () => input(BOTH), notAFolder, NOW);
		expect(out.stdout).toBe(
			"Opus · 5h 24% used, resets 15:00 · 7d 42% used, resets Fri 09:00\n",
		);
		expect(out.stderr).toMatch(/^ai-usage-monitor: snapshot not saved: /);
	});

	it("still prints when the failure can't be turned into text", async () => {
		const out = await statusLineMain(
			() => Promise.reject(Object.create(null)),
			join(root, "cache"),
			NOW,
		);
		expect(out).toEqual({
			stdout: "\n",
			stderr: "ai-usage-monitor: unknown error\n",
		});
	});

	it("prints an empty line when reading stdin fails", async () => {
		const out = await statusLineMain(
			async () => {
				throw new Error("EIO: read failed");
			},
			join(root, "cache"),
			NOW,
		);
		expect(out).toEqual({
			stdout: "\n",
			stderr: "ai-usage-monitor: EIO: read failed\n",
		});
	});
});
