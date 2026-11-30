import { randomBytes } from "node:crypto";
import { chmod, lstat, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CLAUDE_SNAPSHOT_FILE } from "@ai-usage-monitor/core";

/**
 * Saves the snapshot so only the user can read it: folder `0700`, file `0600`.
 * The write is atomic (temp file, then rename), so a reader never sees half a
 * file, and a symbolic link in the file's place is replaced, not followed.
 * Refuses a folder that is a symbolic link or belongs to another user.
 */
export async function writeSnapshot(
	dir: string,
	content: string,
): Promise<void> {
	await mkdir(dir, { recursive: true, mode: 0o700 });
	const info = await lstat(dir);
	if (!info.isDirectory()) {
		throw new Error(`${dir} is not a folder (symbolic links are refused)`);
	}
	const uid = process.getuid?.();
	if (uid !== undefined && info.uid !== uid) {
		throw new Error(`${dir} belongs to another user`);
	}
	if ((info.mode & 0o777) !== 0o700) await chmod(dir, 0o700);

	const suffix = randomBytes(8).toString("hex");
	const tmp = join(dir, `.${CLAUDE_SNAPSHOT_FILE}.${suffix}.tmp`);
	try {
		// "wx": fail rather than write through anything already at that path.
		await writeFile(tmp, content, { mode: 0o600, flag: "wx" });
		await rename(tmp, join(dir, CLAUDE_SNAPSHOT_FILE));
	} catch (error) {
		await rm(tmp, { force: true });
		throw error;
	}
}
