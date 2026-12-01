/**
 * Node implementations of the file access core needs, for the local server
 * and the status-line script. Kept out of the main entry point so the rest of
 * core runs without Node (browser demo, Tauri).
 */
import { constants } from "node:fs";
import { lstat, open, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { snapshotDirFrom } from "./claude.js";
import { codexHomeFrom } from "./codex.js";
import type { LogSource } from "./log-tail.js";
import { claudeProjectsDirFrom } from "./token-logs.js";

function isMissing(error: unknown): boolean {
	const code = (error as NodeJS.ErrnoException | null)?.code;
	return code === "ENOENT" || code === "ENOTDIR";
}

/**
 * Opens a regular file for reading without following a symbolic link.
 * O_NOFOLLOW: if the file was swapped for a symbolic link after listFiles,
 * opening fails instead of reading the link's target. O_NONBLOCK: opening a
 * FIFO swapped in would otherwise wait for a writer; it has no effect on
 * reading a regular file.
 */
async function openRegular(path: string) {
	const file = await open(
		path,
		constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
	);
	try {
		const stats = await file.stat();
		if (!stats.isFile()) throw new Error(`${path} is not a regular file`);
		return { file, stats };
	} catch (error) {
		await file.close();
		throw error;
	}
}

/** Device and inode: the same for a file however it is renamed. */
function fileId(stats: { dev: number; ino: number }): string {
	return `${stats.dev}:${stats.ino}`;
}

/** How far ahead to look per read when skipping an over-long line. */
const SKIP_STEP_BYTES = 1024 * 1024;

export const nodeFiles: LogSource = {
	async listFiles(dir) {
		try {
			// Don't follow `dir` itself if it is a link (e.g. a symlinked
			// archived_sessions pointing outside $CODEX_HOME).
			if (!(await lstat(dir)).isDirectory()) return [];
			const entries = await readdir(dir, {
				recursive: true,
				withFileTypes: true,
			});
			// Dirent.isFile() is false for symbolic links, so links inside are not followed.
			return entries
				.filter((entry) => entry.isFile())
				.map((entry) => join(entry.parentPath, entry.name));
		} catch (error) {
			if (isMissing(error)) return [];
			throw error;
		}
	},
	async readText(path) {
		const { file } = await openRegular(path);
		try {
			return await file.readFile("utf8");
		} finally {
			await file.close();
		}
	},
	async stat(path) {
		const { file, stats } = await openRegular(path);
		await file.close();
		return { size: stats.size, mtimeMs: stats.mtimeMs, id: fileId(stats) };
	},
	async readLines(path, offset, maxBytes) {
		const { file, stats } = await openRegular(path);
		const id = fileId(stats);
		const { size, mtimeMs } = stats;
		try {
			const read = async (at: number, length: number) => {
				const buffer = Buffer.alloc(Math.max(0, Math.min(length, size - at)));
				let filled = 0;
				while (filled < buffer.length) {
					const { bytesRead } = await file.read(
						buffer,
						filled,
						buffer.length - filled,
						at + filled,
					);
					if (bytesRead === 0) break;
					filled += bytesRead;
				}
				return buffer.subarray(0, filled);
			};
			const chunk = await read(offset, maxBytes);
			// Up to the last line break, so a line being written (and a UTF-8
			// character cut in half) waits for the next call.
			const lastBreak = chunk.lastIndexOf(0x0a);
			if (lastBreak >= 0) {
				return {
					text: chunk.subarray(0, lastBreak + 1).toString("utf8"),
					end: offset + lastBreak + 1,
					size,
					mtimeMs,
					id,
				};
			}
			if (chunk.length < maxBytes)
				return { text: "", end: offset, size, mtimeMs, id };
			// One line longer than maxBytes: skip it, up to its line break.
			for (let at = offset + chunk.length; at < size; ) {
				const more = await read(at, SKIP_STEP_BYTES);
				if (more.length === 0) break;
				const lineBreak = more.indexOf(0x0a);
				if (lineBreak >= 0)
					return { text: "", end: at + lineBreak + 1, size, mtimeMs, id };
				at += more.length;
			}
			// Its end isn't written yet: try again on the next call.
			return { text: "", end: offset, size, mtimeMs, id };
		} finally {
			await file.close();
		}
	},
};

/** `$CODEX_HOME` if set, else `~/.codex`, for the current process. */
export function defaultCodexHome(): string {
	return codexHomeFrom(process.env, homedir());
}

/** `~/.cache/ai-usage-monitor`, where the Claude snapshot lives. */
export function defaultSnapshotDir(): string {
	return snapshotDirFrom(homedir());
}

/** `$CLAUDE_CONFIG_DIR/projects` or `~/.claude/projects`, where Claude Code keeps its session logs. */
export function defaultClaudeProjectsDir(): string {
	return claudeProjectsDirFrom(process.env, homedir());
}
