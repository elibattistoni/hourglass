/**
 * `pnpm statusline:install | uninstall | status`: adds or removes this
 * project's status line in Claude Code's `settings.json`.
 *
 * - Changes only the `statusLine` entry (see `settings.ts`), shows it before
 *   and after, and never prints the rest of the file (it can hold tokens).
 * - Saves a copy of the file (`0600`) before every change, and puts the old
 *   copy back if the change is refused at the last moment.
 * - Writes the settings file in place, so it keeps its ACLs, extended
 *   attributes, owner and hard links.
 * - Asks before replacing a status line that isn't this project's.
 * - Uninstall puts back the status line from before install (per link
 *   target, for a settings file that is a symbolic link).
 * - Writes nothing if the file isn't valid UTF-8 or JSON, or changed meanwhile.
 */
import { createHash, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import {
	lstat,
	mkdir,
	open,
	readFile,
	realpath,
	rename,
	rm,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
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
		io.err(`${(error as Error).message}\nNothing was changed.\n`);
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

type Handle = Awaited<ReturnType<typeof open>>;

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

function changedError(file: SettingsFile): Error {
	return new Error(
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

/**
 * Writes the new settings in place, through the handle the last check read,
 * so the file keeps its ACLs, extended attributes, owner and hard links (a
 * new file renamed over it would lose them). Not atomic: a reader can catch
 * the file half-written for a moment, and a crash during the write would
 * leave it cut short; a backup of the old bytes is always written first.
 * A file that didn't exist is created exclusively (`O_EXCL`).
 */
async function writeSettings(file: SettingsFile, text: string): Promise<void> {
	const data = Buffer.from(text, "utf8");
	if (file.bytes === null) {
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
			await writeAll(handle, data);
			await handle.sync();
		} finally {
			await handle.close();
		}
		return;
	}
	const handle = await reopen(file, constants.O_RDWR);
	try {
		await checkUnchanged(file, handle);
		await handle.truncate(0);
		await writeAll(handle, data);
		await handle.sync();
	} finally {
		await handle.close();
	}
}

async function isLink(path: string): Promise<boolean> {
	try {
		return (await lstat(path)).isSymbolicLink();
	} catch {
		return false;
	}
}

/**
 * Writes `data` to a temp file next to `path`, then renames it over `path`, so
 * a crash never leaves a half-written file. For backups, which are this
 * project's own files. The temp file is created exclusively (`wx`: fails on
 * any existing file or link).
 */
async function writeAtomic(
	path: string,
	data: Buffer,
	mode: number,
): Promise<void> {
	const temp = join(
		dirname(path),
		`.${basename(path)}.${randomBytes(8).toString("hex")}.tmp`,
	);
	const file = await open(temp, "wx", 0o600);
	try {
		try {
			await file.writeFile(data);
			await file.chmod(mode);
			await file.sync();
		} finally {
			await file.close();
		}
		await rename(temp, path);
	} catch (error) {
		await rm(temp, { force: true });
		throw error;
	}
}

/**
 * Sets a backup to `bytes` (`0600`), or removes it for `null`, and returns
 * how to put the previous one back.
 */
async function setBackup(
	path: string,
	bytes: Buffer | null,
): Promise<() => Promise<void>> {
	let previous: Buffer | null = null;
	try {
		previous = await readFile(path);
	} catch (error) {
		if (errorCode(error) !== "ENOENT") throw error;
	}
	if (bytes === null) await rm(path, { force: true });
	else await writeAtomic(path, bytes, 0o600);
	return async () => {
		if (previous === null) await rm(path, { force: true });
		else await writeAtomic(path, previous, 0o600);
	};
}

/**
 * Checks, updates the backups, then writes the settings (checking again). If
 * the write is refused, the backups go back to what they were, so a refused
 * run changes nothing.
 */
async function commit(
	file: SettingsFile,
	text: string,
	backups: ReadonlyArray<readonly [string, Buffer | null]>,
	io: SetupIo,
): Promise<void> {
	await assertUnchanged(file);
	const undo: Array<() => Promise<void>> = [];
	try {
		for (const [path, bytes] of backups)
			undo.push(await setBackup(path, bytes));
		await io.beforeWrite?.();
		await writeSettings(file, text);
	} catch (error) {
		for (const restore of undo.reverse()) await restore();
		throw error;
	}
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
