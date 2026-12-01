import { type FSWatcher, lstatSync, watch } from "node:fs";

export interface WatchTarget {
	path: string;
	/** Also watch subfolders (Codex keeps logs in `sessions/YYYY/MM/DD`). */
	recursive: boolean;
}

export interface SourceWatcher {
	/** Tries again to watch folders that were missing or failed. */
	retryMissing(): void;
	close(): void;
}

/**
 * Calls `onChange` (at most once per `debounceMs`) when anything changes in
 * the watched folders. A folder that doesn't exist yet (e.g. Codex not used
 * yet) is skipped; `retryMissing` picks it up later. A folder that is a
 * symbolic link is skipped too, as the readers don't follow links either.
 * Events only trigger a re-read: their file names are never trusted.
 */
export function watchSources(
	targets: readonly WatchTarget[],
	onChange: () => void,
	debounceMs: number,
): SourceWatcher {
	const watchers = new Map<string, FSWatcher>();
	let timer: NodeJS.Timeout | null = null;
	let closed = false;

	const changed = () => {
		if (closed || timer !== null) return;
		timer = setTimeout(() => {
			timer = null;
			if (!closed) onChange();
		}, debounceMs);
	};

	const start = (target: WatchTarget) => {
		try {
			if (!lstatSync(target.path).isDirectory()) return;
			const watcher = watch(target.path, { recursive: target.recursive });
			watcher.on("change", changed);
			watcher.on("error", () => {
				// E.g. the folder was deleted: stop, and try again later.
				watcher.close();
				watchers.delete(target.path);
				changed();
			});
			watchers.set(target.path, watcher);
		} catch {
			// Missing or not watchable: retryMissing tries again.
		}
	};

	const retryMissing = () => {
		if (closed) return;
		for (const target of targets) {
			if (!watchers.has(target.path)) start(target);
		}
	};

	retryMissing();

	return {
		retryMissing,
		close() {
			closed = true;
			if (timer !== null) clearTimeout(timer);
			for (const watcher of watchers.values()) watcher.close();
			watchers.clear();
		},
	};
}
