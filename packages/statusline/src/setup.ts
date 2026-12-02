/**
 * `pnpm statusline:install | uninstall | status`: adds or removes this
 * project's status line in Claude Code's `settings.json`.
 *
 * - Changes only the `statusLine` entry (see `settings.ts`), shows it before
 *   and after, and never prints the rest of the file (it can hold tokens).
 * - Saves a copy of the file (`0600`, no ACL) before every change, and puts
 *   the earlier copy back if the change is refused at the last moment.
 * - If writing fails halfway, writes the old content back and keeps the copy.
 * - Writes the settings file in place, so it keeps its ACLs, extended
 *   attributes, owner and hard links.
 * - Asks before replacing a status line that isn't this project's.
 * - Uninstall puts back the status line from before install (per link
 *   target, for a settings file that is a symbolic link).
 * - Writes nothing if the file isn't valid UTF-8 or JSON, or changed meanwhile.
 */
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import {
	type FileHandle,
	link,
	lstat,
	mkdir,
	open,
	readdir,
	readFile,
	readlink,
	realpath,
	rename,
	rm,
	symlink,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { claudeConfigDirFrom } from "@ai-usage-monitor/core";
import {
	commandFor,
	isOurs,
	parseSettings,
	type StatusLineValue,
	statusLineFor,
	withStatusLine,
} from "./settings.js";

/** Backup from before install: where uninstall finds the old status line. */
export const INSTALL_BACKUP_SUFFIX = ".before-ai-usage-monitor.bak";
/** Backup from before uninstall. */
export const UNINSTALL_BACKUP_SUFFIX = ".before-ai-usage-monitor-uninstall.bak";
/**
 * Backup from before an install that updates this project's own entry (e.g.
 * from a moved folder), when the install backup is kept.
 */
export const UPDATE_BACKUP_SUFFIX = ".before-ai-usage-monitor-update.bak";

/**
 * Where install keeps the file from before install. For a settings file that
 * is a symbolic link, the name holds a short hash of the file it points to,
 * so each target (e.g. dotfiles profiles) keeps its own; the backup stays
 * next to the link, not in the target's folder.
 */
export function installBackupPath(
	path: string,
	linkTarget: string | null,
): string {
	if (linkTarget === null) return path + INSTALL_BACKUP_SUFFIX;
	const tag = createHash("sha256").update(linkTarget).digest("hex").slice(0, 6);
	return `${path}.before-ai-usage-monitor.${tag}.bak`;
}

export interface SetupIo {
	env: Readonly<Record<string, string | undefined>>;
	homeDir: string;
	/** Absolute path of the built status-line script (`dist/main.js`). */
	scriptPath: string;
	out: (text: string) => void;
	err: (text: string) => void;
	/** Asks a yes/no question; `null` when there's no terminal to ask in. */
	confirm: ((question: string) => Promise<boolean>) | null;
	/** Tests only: runs after the backups are set, just before the write. */
	beforeWrite?: () => Promise<void>;
	/** Tests only: runs at each step of writing settings.json, with its handle. */
	duringWrite?: (stage: WriteStage, handle: FileHandle) => Promise<void>;
	/** Tests only: runs just before a new backup is renamed into place. */
	beforeBackupRename?: (path: string) => Promise<void>;
}

/** The steps of writing settings.json, for {@link SetupIo.duringWrite}. */
export type WriteStage = "checked" | "truncated" | "written" | "synced";

/** An error whose message says what changed: no "Nothing was changed.". */
class ReportedError extends Error {}

function message(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export const USAGE = `Usage:
  pnpm statusline:install [--replace]   add this project's status line to Claude Code
  pnpm statusline:uninstall             remove it and put back the one from before
  pnpm statusline:status                show what's set now; changes nothing

--replace  replace another status line without asking (uninstall puts it back)
`;

/** Runs a setup command; returns the process exit code. */
export async function runSetup(args: string[], io: SetupIo): Promise<number> {
	const [command, ...flags] = args;
	const replace = flags.includes("--replace");
	const unknown = flags.filter(
		(flag) => !(command === "install" && flag === "--replace"),
	);
	if (command === "--help" || command === "-h") {
		io.out(USAGE);
		return 0;
	}
	if (
		unknown.length > 0 ||
		(command !== "install" && command !== "uninstall" && command !== "status")
	) {
		io.err(USAGE);
		return 2;
	}
	const settingsPath = join(
		claudeConfigDirFrom(io.env, io.homeDir),
		"settings.json",
	);
	try {
		if (command === "install") return await install(settingsPath, replace, io);
		if (command === "uninstall") return await uninstall(settingsPath, io);
		return await status(settingsPath, io);
	} catch (error) {
		io.err(
			error instanceof ReportedError
				? `${error.message}\n`
				: `${message(error)}\nNothing was changed.\n`,
		);
		return 1;
	}
}

interface SettingsFile {
	/** The path Claude Code reads (it may be a symbolic link). */
	path: string;
	/** The file written: the link's target, so the link stays a link. */
	target: string;
	/** Whether `path` is a symbolic link (then backups are kept per target). */
	linked: boolean;
	/** The file's bytes, or `null` if it doesn't exist yet. */
	bytes: Buffer | null;
	text: string | null;
	/** Permission bits, to notice a change. */
	mode: number;
	/** Device and inode of the target, or `null` if it doesn't exist yet. */
	id: string | null;
}

type Handle = FileHandle;

function errorCode(error: unknown): string | undefined {
	return (error as NodeJS.ErrnoException | null)?.code;
}

/** Device and inode: the same for a file however it is renamed. */
function fileId(info: { dev: number; ino: number }): string {
	return `${info.dev}:${info.ino}`;
}

/**
 * Opens a regular file without following a link (`O_NOFOLLOW`) and without
 * waiting on a FIFO (`O_NONBLOCK`; no effect on a regular file).
 */
async function openRegular(path: string, flags: number): Promise<Handle> {
	const handle = await open(
		path,
		flags | constants.O_NOFOLLOW | constants.O_NONBLOCK,
	);
	try {
		if (!(await handle.stat()).isFile()) {
			throw new Error(`${path} isn't a regular file.`);
		}
		return handle;
	} catch (error) {
		await handle.close();
		throw error;
	}
}

async function readSettings(path: string): Promise<SettingsFile> {
	let target = path;
	let linked = false;
	try {
		if ((await lstat(path)).isSymbolicLink()) {
			linked = true;
			target = await realpath(path);
		}
	} catch (error) {
		if (errorCode(error) === "ENOENT") {
			// A missing file, or a link to a missing file: refuse the latter,
			// so the link isn't replaced by a plain file.
			if (await isLink(path)) {
				throw new Error(`${path} is a link to a file that doesn't exist.`);
			}
			return {
				path,
				target,
				linked,
				bytes: null,
				text: null,
				mode: 0o600,
				id: null,
			};
		}
		throw error;
	}
	// Content and details through one handle, so they belong to one file.
	const handle = await openRegular(target, constants.O_RDONLY);
	try {
		const info = await handle.stat();
		const bytes = await handle.readFile();
		return {
			path,
			target,
			linked,
			bytes,
			text: decode(`Can't edit ${path}`, bytes),
			mode: info.mode & 0o777,
			id: fileId(info),
		};
	} finally {
		await handle.close();
	}
}

/**
 * The bytes as UTF-8 text, refusing invalid UTF-8: a lenient decode would
 * turn a bad byte into U+FFFD, and writing the text back would change it in
 * the file. A byte-order mark is kept (so JSON.parse refuses it, unchanged).
 */
function decode(label: string, bytes: Buffer): string {
	try {
		return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
			bytes,
		);
	} catch {
		throw new Error(`${label}: it isn't valid UTF-8.`);
	}
}

/** The file a settings path leads to now: the link's target, or the path. */
async function currentTarget(path: string): Promise<string> {
	try {
		return (await lstat(path)).isSymbolicLink() ? await realpath(path) : path;
	} catch (error) {
		if (errorCode(error) === "ENOENT") return path;
		throw error;
	}
}

/** The settings changed while the command ran. */
class ChangedError extends Error {}

function changedError(file: SettingsFile): Error {
	return new ChangedError(
		`${file.path} changed while this was running. Run the command again.`,
	);
}

/**
 * Throws if the settings changed since they were read: the file a link points
 * to, the file itself (replaced or deleted), its permissions or its content.
 * `handle` is the file opened again (`null` when there was no file: there
 * must still be none). E.g. Claude Code saved a setting, or another install
 * ran, while the question was open.
 */
async function checkUnchanged(
	file: SettingsFile,
	handle: Handle | null,
): Promise<void> {
	if ((await currentTarget(file.path)) !== file.target) {
		throw changedError(file);
	}
	if (handle === null) {
		if (await exists(file.target)) throw changedError(file);
		return;
	}
	const info = await handle.stat();
	const bytes = await handle.readFile();
	if (
		fileId(info) !== file.id ||
		(info.mode & 0o777) !== file.mode ||
		file.bytes === null ||
		!bytes.equals(file.bytes)
	) {
		throw changedError(file);
	}
}

/** Opens the existing settings file again; gone or replaced by a link = changed. */
async function reopen(file: SettingsFile, flags: number): Promise<Handle> {
	try {
		return await openRegular(file.target, flags);
	} catch (error) {
		const code = errorCode(error);
		if (code === "ENOENT" || code === "ELOOP") throw changedError(file);
		throw error;
	}
}

/** The first check, before any backup is touched. */
async function assertUnchanged(file: SettingsFile): Promise<void> {
	if (file.bytes === null) return checkUnchanged(file, null);
	const handle = await reopen(file, constants.O_RDONLY);
	try {
		await checkUnchanged(file, handle);
	} finally {
		await handle.close();
	}
}

async function writeAll(handle: Handle, data: Buffer): Promise<void> {
	let at = 0;
	while (at < data.length) {
		const { bytesWritten } = await handle.write(data, at, data.length - at, at);
		at += bytesWritten;
	}
}

/** Runs `step`; returns what it threw, or `null` if it worked. */
async function attempt(step: () => Promise<void>): Promise<unknown> {
	try {
		await step();
		return null;
	} catch (error) {
		return error ?? new Error("unknown error");
	}
}

/**
 * Throws if the settings path no longer leads to the file open in `handle`
 * (e.g. it was renamed away and another file put in its place). Checked just
 * before the write and again after it.
 */
async function assertPathLeadsTo(
	file: SettingsFile,
	handle: Handle,
): Promise<void> {
	let id: string;
	try {
		if ((await currentTarget(file.path)) !== file.target) {
			throw changedError(file);
		}
		id = fileId(await lstat(file.target));
	} catch (error) {
		if (errorCode(error) === "ENOENT") throw changedError(file);
		throw error;
	}
	if (id !== (await handleId(handle))) throw changedError(file);
}

const handleIds = new WeakMap<Handle, string>();

/**
 * The id of the file open in `handle`, read once: it stays known after an
 * error closes the handle, for the checks that decide the recovery advice.
 */
async function handleId(handle: Handle): Promise<string> {
	let id = handleIds.get(handle);
	if (id === undefined) {
		id = fileId(await handle.stat());
		handleIds.set(handle, id);
	}
	return id;
}

/** Whether the settings path now leads to another file than `handle`'s. */
async function pathMoved(file: SettingsFile, handle: Handle): Promise<boolean> {
	return (
		(await attempt(() => assertPathLeadsTo(file, handle))) instanceof
		ChangedError
	);
}

/** Writing settings.json failed after the file was changed. */
class WriteFailed extends Error {
	constructor(
		readonly failure: unknown,
		/** Why the old content couldn't be put back, or `null` if it was. */
		readonly restoreFailure: unknown,
		/** The settings path now leads to another file, which wasn't touched. */
		readonly moved: boolean,
	) {
		super(message(failure));
	}
}

async function replaceContent(handle: Handle, bytes: Buffer): Promise<void> {
	await handle.truncate(0);
	await writeAll(handle, bytes);
	await handle.sync();
}

/**
 * Writes the new settings in place, through the handle the last check read,
 * so the file keeps its ACLs, extended attributes, owner and hard links (a
 * new file renamed over it would lose them). Not atomic: a reader can catch
 * the file half-written for a moment. If a step fails once the file is
 * being changed, its old bytes are written back ({@link WriteFailed}); a
 * backup of them is always written first. A file that didn't exist is
 * created exclusively (`O_EXCL`).
 */
async function writeSettings(
	file: SettingsFile,
	text: string,
	io: SetupIo,
): Promise<void> {
	const data = Buffer.from(text, "utf8");
	if (file.bytes === null) return createSettings(file, data, io);
	const original = file.bytes;
	const handle = await reopen(file, constants.O_RDWR);
	try {
		await handleId(handle);
		await checkUnchanged(file, handle);
		await io.duringWrite?.("checked", handle);
		await assertPathLeadsTo(file, handle);
		// From here on the file changes: a failure puts the old bytes back.
		try {
			await handle.truncate(0);
			await io.duringWrite?.("truncated", handle);
			await writeAll(handle, data);
			await io.duringWrite?.("written", handle);
			await handle.sync();
			await io.duringWrite?.("synced", handle);
			await assertPathLeadsTo(file, handle);
		} catch (error) {
			throw new WriteFailed(
				error,
				await attempt(() => replaceContent(handle, original)),
				await pathMoved(file, handle),
			);
		}
	} finally {
		// Closing after a synced write can't lose data; don't mask an error.
		await handle.close().catch(() => {});
	}
}

async function createSettings(
	file: SettingsFile,
	data: Buffer,
	io: SetupIo,
): Promise<void> {
	await mkdir(dirname(file.target), { recursive: true, mode: 0o700 });
	await checkUnchanged(file, null);
	let handle: Handle;
	try {
		handle = await open(
			file.target,
			constants.O_WRONLY |
				constants.O_CREAT |
				constants.O_EXCL |
				constants.O_NOFOLLOW,
			0o600,
		);
	} catch (error) {
		if (errorCode(error) === "EEXIST") throw changedError(file);
		throw error;
	}
	try {
		await handleId(handle);
		try {
			await writeAll(handle, data);
			await io.duringWrite?.("written", handle);
			await handle.sync();
			await io.duringWrite?.("synced", handle);
			await assertPathLeadsTo(file, handle);
		} catch (error) {
			throw new WriteFailed(
				error,
				await attempt(() => removeCreated(file, handle)),
				await pathMoved(file, handle),
			);
		}
	} finally {
		await handle.close().catch(() => {});
	}
}

/** Removes the settings file this run created, if the path still leads to it. */
async function removeCreated(
	file: SettingsFile,
	handle: Handle,
): Promise<void> {
	if (fileId(await lstat(file.target)) !== (await handleId(handle))) {
		throw new Error(`${file.target} was replaced`);
	}
	await rm(file.target);
}

async function isLink(path: string): Promise<boolean> {
	try {
		return (await lstat(path)).isSymbolicLink();
	} catch {
		return false;
	}
}

const run = promisify(execFile);

/**
 * Removes any ACL a new file got from its folder, and checks none is left on
 * the file open in `handle`:
 * on macOS a new file inherits the folder's inheritable ACL entries, which
 * can let other accounts read it whatever its `0600` says. Runs on the empty
 * file, before any settings byte is in it. Elsewhere, see the README (Linux
 * default ACLs work the same way).
 */
export async function dropInheritedAcl(
	path: string,
	handle: FileHandle,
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
		throw new Error(`${path} was replaced while the backup was written.`);
	}
	if (lines.length > 1) {
		throw new Error(
			`Can't keep the backup private: ${dirname(path)} gives new files an access list (ACL) that could let other accounts read them, and it couldn't be removed. See its entries with: ls -led ${dirname(path)}`,
		);
	}
}

/**
 * Writes `data` to a temp file next to `path`, then renames it over `path`, so
 * a crash never leaves a half-written file. For backups, which are this
 * project's own files. The temp file is created exclusively (`wx`: fails on
 * any existing file or link) and has no ACL. Returns the new file's id.
 */
async function writeAtomic(
	path: string,
	data: Buffer,
	mode: number,
	beforeRename?: (path: string) => Promise<void>,
): Promise<string> {
	const temp = join(
		dirname(path),
		`.${basename(path)}.${randomBytes(8).toString("hex")}.tmp`,
	);
	const file = await open(temp, "wx", 0o600);
	try {
		let id: string;
		try {
			await dropInheritedAcl(temp, file);
			await file.writeFile(data);
			await file.chmod(mode);
			await file.sync();
			id = fileId(await file.stat());
		} finally {
			await file.close();
		}
		await beforeRename?.(path);
		await rename(temp, path);
		return id;
	} catch (error) {
		const failure = await attempt(() => rm(temp, { force: true }));
		if (failure === null) throw error;
		throw new ReportedError(
			`${message(error)}\nRemoving the temp file failed too (${message(failure)}): ${temp} holds a full copy of the settings; delete it.`,
		);
	}
}

/**
 * Moves `from` to `path` only if nothing is at `path`, in one step (a hard
 * link fails if the name is taken; a symbolic link is recreated the same
 * way). Returns false, leaving `from`, if `path` is taken: e.g. by another
 * run's backup.
 */
async function moveIfFree(from: string, path: string): Promise<boolean> {
	try {
		if ((await lstat(from)).isSymbolicLink()) {
			await symlink(await readlink(from), path);
		} else {
			await link(from, path);
		}
	} catch (error) {
		if (errorCode(error) === "EEXIST") return false;
		throw error;
	}
	await rm(from);
	return true;
}

interface BackupChange {
	path: string;
	/** Where the earlier backup waits until the write is done, if there was one. */
	aside: string | null;
	/** Puts the earlier backup back, unless another run replaced this one since. */
	undo: () => Promise<void>;
}

/**
 * Sets a backup to `bytes` (`0600`), or removes it for `null`. The earlier
 * backup is renamed aside (kept as it is, even a link) until the settings
 * are written, so a refused run can put it back.
 */
async function setBackup(
	path: string,
	bytes: Buffer | null,
	io: SetupIo,
): Promise<BackupChange> {
	let aside: string | null = join(
		dirname(path),
		`.${basename(path)}.${randomBytes(8).toString("hex")}.old`,
	);
	try {
		await rename(path, aside);
	} catch (error) {
		if (errorCode(error) !== "ENOENT") throw error;
		aside = null;
	}
	const earlier = aside;
	/** Puts the earlier backup back, unless another run saved one since. */
	const undoAside = async () => {
		if (earlier === null) return;
		// Another run's backup is the newer one: the earlier one goes.
		if (!(await moveIfFree(earlier, path))) await rm(earlier, { force: true });
	};
	let written: string | null = null;
	if (bytes !== null) {
		try {
			written = await writeAtomic(path, bytes, 0o600, io.beforeBackupRename);
		} catch (error) {
			const failure = await attempt(undoAside);
			if (failure === null) throw error;
			throw new ReportedError(
				`${message(error)}\nThe earlier backup ${path} is at ${earlier}: move it back yourself.`,
			);
		}
	}
	return {
		path,
		aside: earlier,
		undo: async () => {
			let now: string | null = null;
			try {
				now = fileId(await lstat(path));
			} catch (error) {
				if (errorCode(error) !== "ENOENT") throw error;
			}
			if (now !== null && now !== written) {
				// Another run saved its own backup meanwhile: it's the newer one.
				if (earlier !== null) await rm(earlier, { force: true });
				return;
			}
			if (now !== null) await rm(path);
			await undoAside();
		},
	};
}

/**
 * Checks, updates the backups, then writes the settings (checking again). If
 * the write is refused before the file changes, the backups go back to what
 * they were, so a refused run changes nothing. If it fails while the file
 * changes, the old content is written back and the new backups are kept.
 */
async function commit(
	file: SettingsFile,
	text: string,
	backups: ReadonlyArray<readonly [string, Buffer | null]>,
	io: SetupIo,
): Promise<void> {
	await assertUnchanged(file);
	const changes: BackupChange[] = [];
	try {
		for (const [path, bytes] of backups) {
			changes.push(await setBackup(path, bytes, io));
		}
		await io.beforeWrite?.();
		await writeSettings(file, text, io);
	} catch (error) {
		if (!(error instanceof WriteFailed)) return await rollBack(changes, error);
		if (error.restoreFailure === null) {
			// The settings are exactly as before: so are the backups.
			await rollBack(changes, restoredError(file, error));
		}
		// The file may be incomplete: keep every copy, the earlier ones too.
		throw writeFailedReport(file, backups, changes, error);
	}
	await dropAsides(changes, io);
}

/** Puts the earlier backups back, then throws `error` (with any failure). */
async function rollBack(
	changes: BackupChange[],
	error: unknown,
): Promise<never> {
	const failures: string[] = [];
	for (const change of [...changes].reverse()) {
		const failure = await attempt(change.undo);
		if (failure === null) continue;
		failures.push(
			change.aside === null
				? `remove ${change.path} (${message(failure)})`
				: `move ${change.aside} back to ${change.path} (${message(failure)})`,
		);
	}
	if (failures.length === 0) throw error;
	throw new ReportedError(
		`${message(error)}\nThe settings weren't changed, but putting the earlier backup back failed. To do it yourself: ${failures.join("; ")}.`,
	);
}

async function dropAsides(changes: BackupChange[], io: SetupIo): Promise<void> {
	for (const { aside } of changes) {
		if (aside === null) continue;
		const failure = await attempt(() => rm(aside, { force: true }));
		if (failure !== null) {
			io.err(
				`Note: couldn't remove ${aside}, an old backup: ${message(failure)}\n`,
			);
		}
	}
}

function movedNote(file: SettingsFile): string {
	return `${file.path} now leads to another file, which this run didn't touch: the file it edited was moved away from it.`;
}

/** The write failed, but the old content is back (then "Nothing was changed."). */
function restoredError(file: SettingsFile, error: WriteFailed): Error {
	const back =
		file.bytes === null
			? "The new file was removed again."
			: "Its old content was written back.";
	return new Error(
		`Writing ${file.target} failed: ${message(error.failure)}\n${back}${error.moved ? ` ${movedNote(file)}` : ""}`,
	);
}

/** The write failed and so did putting the old content back. */
function writeFailedReport(
	file: SettingsFile,
	backups: ReadonlyArray<readonly [string, Buffer | null]>,
	changes: BackupChange[],
	error: WriteFailed,
): ReportedError {
	const saved = backups.filter(([, bytes]) => bytes !== null).map(([p]) => p);
	const lines = [
		`Writing ${file.target} failed: ${message(error.failure)}`,
		`Putting the old content back failed too: ${message(error.restoreFailure)}.`,
	];
	if (error.moved) {
		lines.push(movedNote(file), "Leave that file as it is.");
		if (saved.length > 0) lines.push(`The old content is in ${saved[0]}.`);
	} else if (file.bytes === null) {
		lines.push(
			`${file.target} may be incomplete. There was no settings file before: remove it.`,
		);
	} else {
		lines.push(
			`${file.target} may be incomplete. Its old content is in ${saved[0]}: copy that file over it.`,
		);
	}
	for (const { path, aside } of changes) {
		if (aside !== null)
			lines.push(`The earlier backup ${path} is kept at ${aside}.`);
	}
	return new ReportedError(lines.join("\n"));
}

function show(value: StatusLineValue | undefined): string {
	if (value === undefined) return "  (none)\n";
	return `${JSON.stringify(value, null, 2)
		.split("\n")
		.map((line) => `  ${line}`)
		.join("\n")}\n`;
}

function parsedOrThrow(file: SettingsFile) {
	const parsed = parseSettings(file.text);
	if (!parsed.ok) {
		throw new Error(`Can't edit ${file.path}: ${parsed.reason}.`);
	}
	return parsed;
}

/** `.git` is a file in a worktree: the status line would break when it's removed. */
async function worktreeWarning(scriptPath: string): Promise<string> {
	const repoRoot = join(dirname(scriptPath), "..", "..", "..");
	try {
		if ((await lstat(join(repoRoot, ".git"))).isFile()) {
			return `Note: ${repoRoot} is a git worktree. The status line breaks when it's removed; install from the main folder to avoid that.\n`;
		}
	} catch {
		// Not a git checkout: nothing to warn about.
	}
	return "";
}

async function install(
	settingsPath: string,
	replace: boolean,
	io: SetupIo,
): Promise<number> {
	try {
		if (!(await lstat(io.scriptPath)).isFile()) throw new Error();
	} catch {
		throw new Error(`${io.scriptPath} doesn't exist. Run pnpm build first.`);
	}
	const file = await readSettings(settingsPath);
	const { current } = parsedOrThrow(file);
	const command = commandFor(io.scriptPath);
	io.out(`Settings: ${file.path}\n`);
	if (isOurs(current) && isRecord(current) && current.command === command) {
		io.out(`The status line is already installed:\n${show(current)}`);
		return 0;
	}
	// Updating our own entry (e.g. the folder moved) keeps its other fields,
	// such as `padding`.
	const next: StatusLineValue =
		isOurs(current) && isRecord(current)
			? { ...current, ...statusLineFor(command) }
			: statusLineFor(command);
	io.out(`Status line now:\n${show(current)}Will become:\n${show(next)}`);
	const replacesOther = current !== undefined && !isOurs(current);
	if (replacesOther && !replace) {
		if (io.confirm === null) {
			io.err(
				"Not changed: another status line is set. To replace it (uninstall puts it back), run:\n  pnpm statusline:install --replace\n",
			);
			return 1;
		}
		io.out(
			"A copy of settings.json is kept; uninstall puts the current one back.\n",
		);
		if (!(await io.confirm("Replace it? [y/N] "))) {
			io.out("Not changed.\n");
			return 0;
		}
	}
	const text = withStatusLine(file.text, next);
	const installBackup = installBackupPath(
		file.path,
		file.linked ? file.target : null,
	);
	let backup: string | null = null;
	if (file.bytes === null) {
		// No settings before: an old backup would bring back a status line
		// from a settings file that no longer exists.
		await commit(file, text, [[installBackup, null]], io);
	} else {
		// Reinstalling over our own status line keeps the first backup, which
		// holds the status line from before; this run's copy goes elsewhere.
		backup =
			isOurs(current) && (await exists(installBackup))
				? file.path + UPDATE_BACKUP_SUFFIX
				: installBackup;
		await commit(file, text, [[backup, file.bytes]], io);
	}
	if (backup !== null) io.out(`Backup: ${backup}\n`);
	io.out(
		"Installed. Claude Code shows it on its next status-line update; restart open sessions if it doesn't.\n",
	);
	io.out(await worktreeWarning(io.scriptPath));
	return 0;
}

async function uninstall(settingsPath: string, io: SetupIo): Promise<number> {
	const file = await readSettings(settingsPath);
	const { current } = parsedOrThrow(file);
	io.out(`Settings: ${file.path}\n`);
	if (current === undefined) {
		io.out("No status line is set. Nothing to remove.\n");
		return 0;
	}
	if (!isOurs(current)) {
		io.err(
			`The status line isn't this project's, so it was left as is:\n${show(current)}`,
		);
		return 1;
	}
	const backupPath = installBackupPath(
		file.path,
		file.linked ? file.target : null,
	);
	const previous = await previousStatusLine(backupPath, io);
	if (!(await exists(backupPath)))
		await otherInstallBackups(file, backupPath, io);
	io.out(`Status line now:\n${show(current)}Will become:\n${show(previous)}`);
	const text = withStatusLine(file.text, previous);
	const uninstallBackup = file.path + UNINSTALL_BACKUP_SUFFIX;
	await commit(file, text, [[uninstallBackup, file.bytes]], io);
	io.out(`Backup: ${uninstallBackup}\n`);
	io.out(
		previous === undefined
			? "Removed.\n"
			: "Removed; the status line from before install is back.\n",
	);
	return 0;
}

/**
 * The status line saved in the install backup, unless it's this project's
 * own (then there was none before). `undefined` means "remove the entry".
 */
async function previousStatusLine(
	backupPath: string,
	io: SetupIo,
): Promise<StatusLineValue | undefined> {
	let text: string;
	try {
		text = decode(
			`Can't read the backup ${backupPath}`,
			await readFile(backupPath),
		);
	} catch (error) {
		if (errorCode(error) !== "ENOENT") throw error;
		io.out(
			`No backup from install (${backupPath}): there's nothing to put back.\n`,
		);
		return undefined;
	}
	const parsed = parseSettings(text);
	if (!parsed.ok) {
		throw new Error(`Can't read the backup ${backupPath}: ${parsed.reason}.`);
	}
	return isOurs(parsed.current) ? undefined : parsed.current;
}

/**
 * Install backups of other link targets, or from before settings.json became
 * (or stopped being) a link. Not used automatically, since they may belong
 * to another profile: listed with their status line, to restore by hand.
 */
async function otherInstallBackups(
	file: SettingsFile,
	expected: string,
	io: SetupIo,
): Promise<void> {
	const name = basename(file.path);
	const pattern = /^\.before-ai-usage-monitor(\.[0-9a-f]{6})?\.bak$/;
	let names: string[];
	try {
		names = await readdir(dirname(file.path));
	} catch {
		return;
	}
	const others = names
		.filter((n) => n.startsWith(name) && pattern.test(n.slice(name.length)))
		.map((n) => join(dirname(file.path), n))
		.filter((p) => p !== expected)
		.sort();
	if (others.length === 0) return;
	io.out(
		"Other install backups exist (another link target, or from before settings.json became or stopped being a link). They aren't used; if one holds the status line you want back, copy it into settings.json yourself:\n",
	);
	for (const path of others) {
		const found = await attempt(async () => {
			const parsed = parseSettings(decode(path, await readFile(path)));
			if (!parsed.ok) throw new Error(parsed.reason);
			io.out(`  ${path}\n${show(parsed.current)}`);
		});
		if (found !== null) io.out(`  ${path} (can't be read)\n`);
	}
}

async function status(settingsPath: string, io: SetupIo): Promise<number> {
	const file = await readSettings(settingsPath);
	io.out(
		`Settings: ${file.path}${file.bytes === null ? " (doesn't exist)" : ""}\n`,
	);
	const { current } = parsedOrThrow(file);
	io.out(`Status line:\n${show(current)}`);
	if (current === undefined) {
		io.out("Not installed.\n");
	} else if (!isOurs(current)) {
		io.out("It isn't this project's status line.\n");
	} else if (
		isRecord(current) &&
		current.command === commandFor(io.scriptPath)
	) {
		const built = await exists(io.scriptPath);
		io.out(
			built
				? "Installed, from this folder.\n"
				: "Installed, from this folder, but the script isn't built: run pnpm build.\n",
		);
	} else {
		io.out("Installed, from another folder.\n");
	}
	const backupPath = installBackupPath(
		file.path,
		file.linked ? file.target : null,
	);
	if (await exists(backupPath)) io.out(`Backup from install: ${backupPath}\n`);
	return 0;
}

function isRecord(
	value: StatusLineValue | undefined,
): value is { [key: string]: StatusLineValue } {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function exists(path: string): Promise<boolean> {
	try {
		await lstat(path);
		return true;
	} catch {
		return false;
	}
}
