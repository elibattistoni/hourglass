import { execFile } from "node:child_process";
import type { FileHandle } from "node:fs/promises";
import { dirname } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/**
 * Removes any ACL a new file got from its folder, and checks none is left on
 * the file open in `handle`:
 * on macOS a new file inherits the folder's inheritable ACL entries, which
 * can let other accounts read it whatever its `0600` says. Run it on the
 * empty file, before any byte is in it. `what` names the file in errors
 * (e.g. "the backup"). Elsewhere, see the README (Linux default ACLs work the
 * same way).
 */
export async function dropInheritedAcl(
	path: string,
	handle: FileHandle,
	what: string,
): Promise<void> {
	if (process.platform !== "darwin") return;
	// Fails on a file system without ACLs; the check below decides.
	await run("/bin/chmod", ["-N", path]).catch(() => {});
	// `-i` prints the inode: the check must be about the file open in
	// `handle`, not another one put at `path` meanwhile.
	const { stdout } = await run("/bin/ls", ["-ledi", path], {
		env: { LC_ALL: "C" },
	});
	const lines = stdout.trimEnd().split("\n");
	const inode = /^\s*(\d+)\s/.exec(lines[0] ?? "")?.[1];
	if (inode !== String((await handle.stat()).ino)) {
		throw new Error(`${path} was replaced while ${what} was written.`);
	}
	if (lines.length > 1) {
		throw new Error(
			`Can't keep ${what} private: ${dirname(path)} gives new files an access list (ACL) that could let other accounts read them, and it couldn't be removed. See its entries with: ls -led ${dirname(path)}`,
		);
	}
}
