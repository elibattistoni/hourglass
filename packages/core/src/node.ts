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
import { claudeProjectsDirFrom } from "./token-logs.js";
import type { LogSource } from "./tokens.js";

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
		return { size: stats.size, mtimeMs: stats.mtimeMs };
	},
	async readLines(path, offset) {
		const { file, stats } = await openRegular(path);
		try {
			const length = Math.max(0, stats.size - offset);
			const buffer = Buffer.alloc(length);
			let read = 0;
			while (read < length) {
				const { bytesRead } = await file.read(
					buffer,
					read,
					length - read,
					offset + read,
				);
				if (bytesRead === 0) break;
				read += bytesRead;
			}
			// Up to the last line break, so a line being written (and a UTF-8
			// character cut in half) waits for the next call.
			const lastBreak = buffer.subarray(0, read).lastIndexOf(0x0a);
			if (lastBreak < 0) return { text: "", end: offset };
			return {
				text: buffer.subarray(0, lastBreak + 1).toString("utf8"),
				end: offset + lastBreak + 1,
			};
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
