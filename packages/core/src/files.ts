/**
 * File access passed into the parsers, so core stays free of Node APIs:
 * Node's fs in R1 (see `@ai-usage-monitor/core/node`), Tauri's scoped fs in R2.
 */
export interface FileSource {
	/**
	 * Paths of all regular files under `dir`, recursively. Symbolic links are
	 * not followed. A missing `dir` gives an empty list.
	 */
	listFiles(dir: string): Promise<string[]>;
	/** The file's content as UTF-8 text. */
	readText(path: string): Promise<string>;
}
