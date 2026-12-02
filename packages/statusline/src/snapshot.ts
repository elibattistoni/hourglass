import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { CLAUDE_SNAPSHOT_FILE } from "@ai-usage-monitor/core";
import { dropInheritedAcl } from "./acl.js";

export interface WriteOptions {
	/** The user who must own the folder. Default: the current process's user. */
	uid?: number | undefined;
}

/** Temp files older than this are left over from a cancelled run. */
const STALE_TEMP_SECONDS = 60;

const TEMP_FILE = new RegExp(
	`^\\.${CLAUDE_SNAPSHOT_FILE.replaceAll(".", "\\.")}\\.[0-9a-f]{16}\\.tmp$`,
);

function errorCode(error: unknown): string | undefined {
	return (error as NodeJS.ErrnoException | null)?.code;
}

/**
 * Checks the folder through a handle opened without following links, so the
 * check and the permission change apply to the same folder even if the path
 * is swapped in between.
 */
async function secureFolder(dir: string, uid: number | undefined) {
	let folder: Awaited<ReturnType<typeof open>>;
	try {
		folder = await open(
			dir,
			constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
		);
	} catch (error) {
		const code = errorCode(error);
		if (code === "ELOOP" || code === "ENOTDIR") {
			throw new Error(`${dir} is not a folder (symbolic links are refused)`);
		}
		throw error;
	}
	try {
		const info = await folder.stat();
		if (uid !== undefined && info.uid !== uid) {
			throw new Error(`${dir} belongs to another user`);
		}
		if ((info.mode & 0o777) !== 0o700) await folder.chmod(0o700);
	} finally {
		await folder.close();
	}
}

/**
 * Removes temp files a cancelled run left behind (Claude Code cancels a
 * running status-line script when a new update arrives). Only our own,
 * regular, older than {@link STALE_TEMP_SECONDS}: a younger one may belong to
 * a run still in progress.
 */
async function removeStaleTemps(dir: string, uid: number | undefined) {
	const cutoff = Date.now() - STALE_TEMP_SECONDS * 1000;
	for (const name of await readdir(dir)) {
		if (!TEMP_FILE.test(name)) continue;
		const path = join(dir, name);
		try {
			const info = await lstat(path);
			if (
				info.isFile() &&
				(uid === undefined || info.uid === uid) &&
				info.mtimeMs < cutoff
			) {
				await rm(path, { force: true });
			}
		} catch {
			// Removed by another run meanwhile.
		}
	}
}

/**
 * Saves the snapshot so only the user can read it: folder `0700`, file `0600`
 * and, on macOS, no ACL inherited from the folders above. The write is atomic
 * (temp file, then rename), so a reader never sees half a file, and a
 * symbolic link in the file's place is replaced, not followed. Refuses a
 * folder that is a symbolic link or belongs to another user.
 */
export async function writeSnapshot(
	dir: string,
	content: string,
	options: WriteOptions = {},
): Promise<void> {
	const uid = "uid" in options ? options.uid : process.getuid?.();
	await mkdir(dir, { recursive: true, mode: 0o700 });
	await secureFolder(dir, uid);
	await removeStaleTemps(dir, uid);

	const suffix = randomBytes(8).toString("hex");
	const tmp = join(dir, `.${CLAUDE_SNAPSHOT_FILE}.${suffix}.tmp`);
	// "wx": fail rather than write through anything already at that path. If
	// this fails, the file at `tmp` isn't ours, so it is left alone.
	const file = await open(tmp, "wx", 0o600);
	try {
		try {
			await dropInheritedAcl(tmp, file, "the snapshot");
			await file.writeFile(content, "utf8");
		} finally {
			await file.close();
		}
		await rename(tmp, join(dir, CLAUDE_SNAPSHOT_FILE));
	} catch (error) {
		await rm(tmp, { force: true });
		throw error;
	}
}
