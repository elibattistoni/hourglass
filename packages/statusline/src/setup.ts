/**
 * `pnpm statusline:install | uninstall | status`: adds or removes this
 * project's status line in Claude Code's `settings.json`.
 *
 * - Changes only the `statusLine` entry (see `settings.ts`), shows it before
 *   and after, and never prints the rest of the file (it can hold tokens).
 * - Saves a copy of the file (`0600`) before every change.
 * - Asks before replacing a status line that isn't this project's.
 * - Uninstall puts back the status line from before install.
 * - Writes nothing if the file isn't valid JSON or changed meanwhile.
 */
import { randomBytes } from "node:crypto";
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

export interface SetupIo {
	env: Readonly<Record<string, string | undefined>>;
	homeDir: string;
	/** Absolute path of the built status-line script (`dist/main.js`). */
	scriptPath: string;
	out: (text: string) => void;
	err: (text: string) => void;
	/** Asks a yes/no question; `null` when there's no terminal to ask in. */
	confirm: ((question: string) => Promise<boolean>) | null;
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
	/** The file's bytes, or `null` if it doesn't exist yet. */
	bytes: Buffer | null;
	text: string | null;
	/** Permission bits to keep. */
	mode: number;
}

function errorCode(error: unknown): string | undefined {
	return (error as NodeJS.ErrnoException | null)?.code;
}

async function readSettings(path: string): Promise<SettingsFile> {
	let target = path;
	try {
		if ((await lstat(path)).isSymbolicLink()) target = await realpath(path);
	} catch (error) {
		if (errorCode(error) === "ENOENT") {
			// A missing file, or a link to a missing file: refuse the latter,
			// so the link isn't replaced by a plain file.
			if (await isLink(path)) {
				throw new Error(`${path} is a link to a file that doesn't exist.`);
			}
			return { path, target, bytes: null, text: null, mode: 0o600 };
		}
		throw error;
	}
	const info = await lstat(target);
	if (!info.isFile()) throw new Error(`${target} isn't a regular file.`);
	const bytes = await readFile(target);
	return {
		path,
		target,
		bytes,
		text: decode(path, bytes),
		mode: info.mode & 0o777,
	};
}

/**
 * The bytes as UTF-8 text, refusing invalid UTF-8: a lenient decode would
 * turn a bad byte into U+FFFD, and writing the text back would change it in
 * the file. A byte-order mark is kept (so JSON.parse refuses it, unchanged).
 */
function decode(path: string, bytes: Buffer): string {
	try {
		return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
			bytes,
		);
	} catch {
		throw new Error(`Can't edit ${path}: it isn't valid UTF-8.`);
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

/**
 * Throws if the settings changed since they were read: content, permissions,
 * or (for a link) the file it points to. E.g. Claude Code saved a setting, or
 * another install ran, while the question was open.
 */
async function assertUnchanged(file: SettingsFile): Promise<void> {
	const changed = new Error(
		`${file.path} changed while this was running. Run the command again.`,
	);
	if ((await currentTarget(file.path)) !== file.target) throw changed;
	let bytes: Buffer | null = null;
	let mode = file.mode;
	try {
		bytes = await readFile(file.target);
		mode = (await lstat(file.target)).mode & 0o777;
	} catch (error) {
		if (errorCode(error) !== "ENOENT") throw error;
	}
	const same =
		bytes === null || file.bytes === null
			? bytes === file.bytes
			: bytes.equals(file.bytes);
	if (!same || mode !== file.mode) throw changed;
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
 * a crash never leaves a half-written file. The temp file is created
 * exclusively (`wx`: fails on any existing file or link). `beforeRename` runs
 * once the temp file is ready; if it throws, nothing is renamed.
 */
async function writeAtomic(
	path: string,
	data: string | Buffer,
	mode: number,
	beforeRename?: () => Promise<void>,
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
		await beforeRename?.();
		await rename(temp, path);
	} catch (error) {
		await rm(temp, { force: true });
		throw error;
	}
}

/**
 * Writes the new settings, checking once more that they didn't change, with
 * the new file already written next to them. The check and the rename are
 * still two steps; the gap is about a millisecond.
 */
async function writeSettings(file: SettingsFile, text: string): Promise<void> {
	await mkdir(dirname(file.target), { recursive: true, mode: 0o700 });
	await writeAtomic(file.target, text, file.mode, () => assertUnchanged(file));
}

/** Saves the file's current bytes as a backup, readable only by you. */
async function backUp(file: SettingsFile, suffix: string): Promise<string> {
	const path = file.path + suffix;
	await writeAtomic(path, file.bytes ?? "", 0o600);
	return path;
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
	// Before touching the backup: a refused install must leave it as it was.
	await assertUnchanged(file);
	const backupPath = file.path + INSTALL_BACKUP_SUFFIX;
	if (file.bytes === null) {
		// No settings before: an old backup would bring back a status line
		// from a settings file that no longer exists.
		await rm(backupPath, { force: true });
	} else if (!isOurs(current) || !(await exists(backupPath))) {
		// Reinstalling over our own status line keeps the first backup, which
		// holds the status line from before.
		await backUp(file, INSTALL_BACKUP_SUFFIX);
	}
	await writeSettings(file, text);
	if (file.bytes !== null) io.out(`Backup: ${backupPath}\n`);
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
	const backupPath = file.path + INSTALL_BACKUP_SUFFIX;
	const previous = await previousStatusLine(backupPath, io);
	io.out(`Status line now:\n${show(current)}Will become:\n${show(previous)}`);
	const text = withStatusLine(file.text, previous);
	await assertUnchanged(file);
	const uninstallBackup = await backUp(file, UNINSTALL_BACKUP_SUFFIX);
	await writeSettings(file, text);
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
		text = await readFile(backupPath, "utf8");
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
	const backupPath = file.path + INSTALL_BACKUP_SUFFIX;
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
