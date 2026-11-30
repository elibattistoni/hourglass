/**
 * Node implementations of the file access core needs, for the local server
 * and the status-line script. Kept out of the main entry point so the rest of
 * core runs without Node (browser demo, Tauri).
 */
import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { codexHomeFrom } from "./codex.js";
import type { FileSource } from "./files.js";

function isMissing(error: unknown): boolean {
	const code = (error as NodeJS.ErrnoException | null)?.code;
	return code === "ENOENT" || code === "ENOTDIR";
}

export const nodeFiles: FileSource = {
	async listFiles(dir) {
		try {
			const entries = await readdir(dir, {
				recursive: true,
				withFileTypes: true,
			});
			// Dirent.isFile() is false for symbolic links, so links are not followed.
			return entries
				.filter((entry) => entry.isFile())
				.map((entry) => join(entry.parentPath, entry.name));
		} catch (error) {
			if (isMissing(error)) return [];
			throw error;
		}
	},
	readText(path) {
		return readFile(path, "utf8");
	},
};

/** `$CODEX_HOME` if set, else `~/.codex`, for the current process. */
export function defaultCodexHome(): string {
	return codexHomeFrom(process.env, homedir());
}
