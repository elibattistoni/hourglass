import { type FSWatcher, lstatSync, watch } from "node:fs";

export interface WatchTarget {
	path: string;
	/** Also watch subfolders (Codex keeps logs in `sessions/YYYY/MM/DD`). */
	recursive: boolean;
}

export interface SourceWatcher {
	/**
	 * Brings the watchers up to date: starts watching folders that were
	 * missing or failed, and moves a watcher to the new folder when its
	 * folder was replaced (deleted and created again).
	 */
	refresh(): void;
	close(): void;
}

interface Watched {
	watcher: FSWatcher;
	/** Device and inode: they identify the folder itself, not its path. */
	dev: number;
	ino: number;
}

/**
 * Calls `onChange` (at most once per `debounceMs`) when anything changes in
 * the watched folders. A folder that doesn't exist yet (e.g. Codex not used
 * yet) is skipped; `refresh` picks it up later. A folder that is a symbolic
 * link is skipped too, as the readers don't follow links either. Events only
 * trigger a re-read: their file names are never trusted.
 */
export function watchSources(
	targets: readonly WatchTarget[],
	onChange: () => void,
	debounceMs: number,
	/** Node's `fs.watch`; tests pass a wrapper to see when watchers start. */
	startWatch: (
		path: string,
		options: { recursive: boolean },
	) => FSWatcher = watch,
): SourceWatcher {
	const watched = new Map<string, Watched>();
	let timer: NodeJS.Timeout | null = null;
	let closed = false;

	const changed = () => {
		if (closed || timer !== null) return;
		timer = setTimeout(() => {
			timer = null;
			if (!closed) onChange();
		}, debounceMs);
	};

	const stop = (path: string) => {
		watched.get(path)?.watcher.close();
		watched.delete(path);
	};

	const update = (target: WatchTarget) => {
		let dev: number;
		let ino: number;
		try {
			const stats = lstatSync(target.path);
			if (!stats.isDirectory()) return stop(target.path);
			({ dev, ino } = stats);
		} catch {
			// Missing: a later refresh tries again.
			return stop(target.path);
		}
		const current = watched.get(target.path);
		if (current !== undefined && current.dev === dev && current.ino === ino) {
			return;
		}
		// New, or replaced: per Node's docs a watcher stays on the folder it
		// was started on (its inode), even after that folder is deleted or
		// renamed. That is how Linux behaves; on macOS 27 with Node 26 the
		// watcher followed the path in a quick check, but restarting it is
		// right either way.
		stop(target.path);
		try {
			const watcher = startWatch(target.path, { recursive: target.recursive });
			watcher.on("change", changed);
			watcher.on("error", () => {
				// E.g. the folder was deleted: stop, and try again later.
				if (watched.get(target.path)?.watcher === watcher) stop(target.path);
				else watcher.close();
				changed();
			});
			watched.set(target.path, { watcher, dev, ino });
		} catch {
			// Not watchable right now: a later refresh tries again.
		}
	};

	const refresh = () => {
		if (closed) return;
		for (const target of targets) update(target);
	};

	refresh();

	return {
		refresh,
		close() {
			closed = true;
			if (timer !== null) clearTimeout(timer);
			for (const path of [...watched.keys()]) stop(path);
		},
	};
}
