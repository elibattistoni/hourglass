/**
 * Incremental reading of append-only logs, shared by the token reader and the
 * Codex quota reader: an unchanged file is not read again, and a grown one
 * only from where the last call stopped. A file that got smaller or was
 * replaced by another file is read again from the start.
 */
import type { FileSource } from "./files.js";
import { trimSlash } from "./guards.js";

/** Size, modification time and identity of a file. */
export interface LogStat {
	size: number;
	mtimeMs: number;
	/**
	 * Identifies the file itself, not its path (device and inode on Node):
	 * it changes when another file is moved to the same path.
	 */
	id: string;
}

/** A {@link FileSource} that can also read a growing log from where it left off. */
export interface LogSource extends FileSource {
	/** Size, modification time and identity of a regular file. */
	stat(path: string): Promise<LogStat>;
	/**
	 * Complete lines from byte `offset` on, reading at most about `maxBytes`:
	 * the text up to and including the last line break read, the byte offset
	 * just after it, and the file's size, modification time and identity as
	 * seen by this read (before reading). A
	 * line still being written is left for the next call; a single line longer
	 * than `maxBytes` is skipped (`text` empty, `end` after it). Rejects like
	 * `readText`.
	 */
	readLines(
		path: string,
		offset: number,
		maxBytes: number,
	): Promise<{ text: string; end: number } & LogStat>;
}

/** The most text one read turns into lines, so a huge log can't fill the memory at once. */
export const MAX_READ_BYTES = 8 * 1024 * 1024;

interface CachedLog<S> {
	size: number;
	mtimeMs: number;
	id: string;
	/** Bytes already parsed. */
	offset: number;
	state: S;
}

/** What one {@link LogTail.update} call does with the files. */
export interface TailHooks<S> {
	/** Folds new complete lines into the file's state. */
	parse(text: string, state: S): void;
	/**
	 * `true` leaves the file out without reading it, and forgets what was
	 * parsed from it (e.g. last modified before the period of interest).
	 */
	skip?(stat: { size: number; mtimeMs: number }): boolean;
	/**
	 * `true` reads the file again from the start even if it hasn't changed
	 * (e.g. its state depends on the time of the call).
	 */
	restart?(state: S): boolean;
	/**
	 * Called before each attempt to read the file's new lines, with the state
	 * they will be parsed into. Skipped when the file is unchanged. A restart
	 * (see `restart`) or a retry after the file was replaced calls it again,
	 * with a fresh state.
	 */
	beforeRead?(state: S): void;
}

/** What {@link LogTail.update} passes to `collect`. */
export interface TailResult<S> {
	/** The state of every file read, in path order. */
	states: S[];
	/** How many `.jsonl` files were listed, read or not. */
	listed: number;
}

/** The file is gone (deleted, or archived to another path since listing). */
function isMissing(error: unknown): boolean {
	const code = (error as { code?: unknown } | null)?.code;
	return code === "ENOENT" || code === "ENOTDIR";
}

/** Thrown when a file was replaced between `stat` and the read. */
class ReplacedError extends Error {}

/**
 * Keeps one state per `.jsonl` file under some folders, built by parsing the
 * file's complete lines, and brings it up to date on each call by parsing
 * only the lines added since.
 */
export class LogTail<S> {
	private readonly cache = new Map<string, CachedLog<S>>();
	private queue: Promise<unknown> = Promise.resolve();

	/**
	 * @param unreadable What a read error other than a missing file does:
	 *   `"reject"` fails the whole call, so incomplete results never look
	 *   complete; `"skip"` leaves that file out.
	 */
	constructor(
		private readonly files: LogSource,
		private readonly newState: () => S,
		private readonly unreadable: "reject" | "skip" = "reject",
	) {}

	/**
	 * Brings every `.jsonl` file under `dirs` up to date, then calls
	 * `collect` with the states. A file that disappears is skipped. Calls run
	 * one at a time, `collect` included, so they never share a half-updated
	 * cache.
	 */
	update<R>(
		dirs: readonly string[],
		hooks: TailHooks<S>,
		collect: (result: TailResult<S>) => R,
	): Promise<R> {
		const run = this.queue.then(async () =>
			collect(await this.updateNow(dirs, hooks)),
		);
		this.queue = run.catch(() => undefined);
		return run;
	}

	private async updateNow(
		dirs: readonly string[],
		hooks: TailHooks<S>,
	): Promise<TailResult<S>> {
		const listed = await Promise.all(
			dirs.map((dir) => this.files.listFiles(trimSlash(dir))),
		);
		const paths = new Set(listed.flat().filter((p) => p.endsWith(".jsonl")));
		for (const path of this.cache.keys()) {
			if (!paths.has(path)) this.cache.delete(path);
		}
		const states: S[] = [];
		for (const path of [...paths].sort()) {
			const log = await this.updateFile(path, hooks);
			if (log !== null) states.push(log.state);
		}
		return { states, listed: paths.size };
	}

	/**
	 * Brings one file up to date. A file replaced while it was read is read
	 * once more from the start; if that is replaced too, it counts as
	 * unreadable rather than being left out silently.
	 */
	private async updateFile(
		path: string,
		hooks: TailHooks<S>,
	): Promise<CachedLog<S> | null> {
		try {
			try {
				return await this.updateOnce(path, hooks);
			} catch (error) {
				if (!(error instanceof ReplacedError)) throw error;
				this.cache.delete(path);
				return await this.updateOnce(path, hooks);
			}
		} catch (error) {
			this.cache.delete(path);
			// Gone (deleted, or archived since listing): the next call won't list it.
			if (isMissing(error) || this.unreadable === "skip") return null;
			throw error;
		}
	}

	private async updateOnce(
		path: string,
		hooks: TailHooks<S>,
	): Promise<CachedLog<S> | null> {
		const { size, mtimeMs, id } = await this.files.stat(path);
		if (hooks.skip?.({ size, mtimeMs })) {
			this.cache.delete(path);
			return null;
		}
		let log = this.cache.get(path);
		const rewritten =
			log !== undefined && size === log.size && mtimeMs !== log.mtimeMs;
		if (
			log === undefined ||
			id !== log.id ||
			size < log.size ||
			rewritten ||
			hooks.restart?.(log.state)
		) {
			log = { size: 0, mtimeMs: 0, id, offset: 0, state: this.newState() };
		}
		if (size !== log.size || mtimeMs !== log.mtimeMs) {
			await this.readNewLines(path, log, hooks, size);
		}
		this.cache.set(path, log);
		return log;
	}

	/**
	 * Parses the file from `log.offset` to its last complete line. Size and
	 * modification time are recorded as the last read saw them, so a write
	 * during the read shows up next time.
	 */
	private async readNewLines(
		path: string,
		log: CachedLog<S>,
		hooks: TailHooks<S>,
		expected: number,
	): Promise<void> {
		hooks.beforeRead?.(log.state);
		for (;;) {
			const chunk = await this.files.readLines(
				path,
				log.offset,
				MAX_READ_BYTES,
			);
			// Another file, or this one cut shorter than what was already read
			// or than `stat` saw: start again from a fresh state.
			if (
				chunk.id !== log.id ||
				chunk.size < log.offset ||
				chunk.size < expected
			) {
				throw new ReplacedError(path);
			}
			hooks.parse(chunk.text, log.state);
			log.size = chunk.size;
			log.mtimeMs = chunk.mtimeMs;
			if (chunk.end <= log.offset) return; // no complete line yet
			log.offset = chunk.end;
			if (log.offset >= chunk.size) return;
		}
	}
}
