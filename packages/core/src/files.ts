/**
 * File access passed into the parsers, so core stays free of Node APIs:
 * Node's fs in R1 (see `@ai-usage-monitor/core/node`), Tauri's scoped fs in R2.
 */
export interface FileSource {
	/**
	 * Paths of all regular files under `dir`, recursively. Symbolic links are
	 * not followed, including `dir` itself. A missing `dir` gives an empty list.
	 * Each path appears once.
	 */
	listFiles(dir: string): Promise<string[]>;
	/**
	 * The file's content as UTF-8 text. Rejects if `path` is a symbolic link
	 * or not a regular file, so a file swapped after `listFiles` isn't followed.
	 */
	readText(path: string): Promise<string>;
}
