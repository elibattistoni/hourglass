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
import type { FileSource } from "./files.js";

function isMissing(error: unknown): boolean {
	const code = (error as NodeJS.ErrnoException | null)?.code;
	return code === "ENOENT" || code === "ENOTDIR";
}

export const nodeFiles: FileSource = {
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
		// O_NOFOLLOW: if the file was swapped for a symbolic link after
		// listFiles, opening fails instead of reading the link's target.
		// O_NONBLOCK: opening a FIFO swapped in would otherwise wait for a
		// writer; it has no effect on reading a regular file.
		const file = await open(
			path,
			constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
		);
		try {
			if (!(await file.stat()).isFile()) {
				throw new Error(`${path} is not a regular file`);
			}
			return await file.readFile("utf8");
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
