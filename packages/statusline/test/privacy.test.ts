/**
 * Privacy checks for the status-line command, end to end: Claude Code's JSON
 * carries the session id, paths, the workspace and, behind a gateway, spend.
 * A marker in each of those must never come out: not on stdout, not on
 * stderr, not in any file the command leaves behind. Only the model's display
 * name, the effort level and each limit's numbers and reset time are
 * printed, by design.
 */
import {
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rm,
	stat,
	utimes,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { statusLineMain } from "../src/statusline.js";

/** Short enough to fit whole in the text a JSON.parse error quotes. */
const MARKER = "Xq7LEAKz";
/** Spend (behind a gateway) is a number: a distinctive one, as a second marker. */
const COST = 9876.54321;
const LEAK = /xq7leakz|9876/i;

/** Unix seconds for a local time, so reset times print the same in any time zone. */
const localTime = (month: number, day: number, h: number) =>
	new Date(2026, month - 1, day, h).getTime() / 1000;

const NOW = localTime(11, 30, 12); // Mon 30 Nov 2026, 12:00

/** Status-line JSON with the marker in every field that isn't printed. */
function payload(): string {
	return JSON.stringify({
		hook_event_name: "Status",
		session_id: `${MARKER}-session`,
		transcript_path: `/Users/u/.claude/projects/-Users-u-${MARKER}/s.jsonl`,
		cwd: `/Users/u/${MARKER}-project`,
		model: { id: `claude-${MARKER}`, display_name: "Opus" },
		workspace: {
			current_dir: `/Users/u/${MARKER}-project`,
			project_dir: `/Users/u/${MARKER}-project`,
		},
		version: "2.1.332",
		output_style: { name: `${MARKER}-style` },
		cost: { total_cost_usd: COST, total_lines_added: 10 },
		effort: { level: "high" },
		rate_limits: {
			five_hour: { used_percentage: 23.5, resets_at: NOW + 3600 },
			seven_day: { used_percentage: 41.2, resets_at: NOW + 86_400 },
			[`${MARKER}_window`]: { used_percentage: 1, label: MARKER },
		},
	});
}

let root: string;
let dir: string;

beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), "aum-statusline-privacy-"));
	dir = join(root, ".cache", "ai-usage-monitor");
});

afterEach(async () => {
	await rm(root, { recursive: true, force: true });
});

/** The content of every file under `root`, names included. */
async function everythingWritten(): Promise<string> {
	const names = await readdir(root, { recursive: true });
	const parts: string[] = [];
	for (const name of names) {
		parts.push(name);
		const path = join(root, name);
		if ((await stat(path)).isFile()) parts.push(await readFile(path, "utf8"));
	}
	return parts.join("\n");
}

describe("the status-line command keeps conversation details private", () => {
	it("prints and saves numbers, reset times, the model name and effort only", async () => {
		const output = await statusLineMain(async () => payload(), dir, NOW);
		expect(output).toEqual({
			stdout:
				"Opus · high · 5h 24% used, resets 13:00 · 7d 42% used, resets Tue 12:00\n",
			stderr: "",
		});
		const written = await everythingWritten();
		expect(written).toContain("claude-rate-limits.json");
		expect(written).not.toMatch(LEAK);
	});

	it("saves only a time from a transcript that exists, never its path", async () => {
		// Outside `root`, so the check below sees only what the command wrote.
		const projects = await mkdtemp(join(tmpdir(), "aum-privacy-transcript-"));
		try {
			const transcript = join(projects, `${MARKER}.jsonl`);
			await writeFile(transcript, `{"cwd":"${MARKER}"}\n`);
			await utimes(transcript, NOW - 60, NOW - 60);
			const input = JSON.stringify({
				...JSON.parse(payload()),
				transcript_path: transcript,
			});
			const output = await statusLineMain(async () => input, dir, NOW);
			expect(output.stdout + output.stderr).not.toMatch(LEAK);
			const written = await everythingWritten();
			expect(written).toContain(`"as_of":${NOW - 60}`);
			expect(written).not.toMatch(LEAK);
		} finally {
			await rm(projects, { recursive: true, force: true });
		}
	});

	it("says nothing from the input when it isn't valid JSON", async () => {
		// V8's JSON.parse error would quote the text around an unquoted value.
		const broken = `{"rate_limits":{},"cwd":${MARKER}}`;
		const output = await statusLineMain(async () => broken, dir, NOW);
		expect(output.stdout + output.stderr).not.toMatch(LEAK);
		expect(await everythingWritten()).not.toMatch(LEAK);
	});

	it("says nothing from the input when saving fails", async () => {
		// A file where the folder should be: the save fails.
		await mkdir(join(root, ".cache"), { recursive: true });
		await writeFile(dir, "not a folder");
		const output = await statusLineMain(async () => payload(), dir, NOW);
		expect(output.stderr).toContain("snapshot not saved");
		expect(output.stdout + output.stderr).not.toMatch(LEAK);
	});
});
