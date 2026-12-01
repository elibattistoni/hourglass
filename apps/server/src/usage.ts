import {
	type FileSource,
	type Glance,
	glance,
	readClaudeUsage,
	readCodexUsage,
	type ToolId,
	type ToolUsage,
} from "@ai-usage-monitor/core";

export interface ToolView {
	usage: ToolUsage;
	/** The window that runs out first, or `null` when there is no data. */
	glance: Glance | null;
}

/** What `/api/usage` returns and each live update carries. */
export interface UsagePayload {
	/** When the server read the sources (Unix seconds). */
	generatedAt: number;
	tools: Record<ToolId, ToolView>;
}

export interface UsageSources {
	files: FileSource;
	/** Folder holding the Claude snapshot (`~/.cache/ai-usage-monitor`). */
	snapshotDir: string;
	/** `$CODEX_HOME` or `~/.codex`. */
	codexHome: string;
}

function view(usage: ToolUsage): ToolView {
	return { usage, glance: glance(usage) };
}

/** Reads both tools' usage at time `now` (Unix seconds). */
export async function readUsage(
	sources: UsageSources,
	now: number,
): Promise<UsagePayload> {
	const [claude, codex] = await Promise.all([
		readClaudeUsage(sources.files, sources.snapshotDir, now),
		readCodexUsage(sources.files, sources.codexHome, now),
	]);
	return {
		generatedAt: now,
		tools: { claude: view(claude), codex: view(codex) },
	};
}

/**
 * Wraps a reader so concurrent callers share one read in flight instead of
 * each reading every Codex log again.
 */
export function shareInFlight<T>(read: () => Promise<T>): () => Promise<T> {
	let inFlight: Promise<T> | null = null;
	return () => {
		inFlight ??= read().finally(() => {
			inFlight = null;
		});
		return inFlight;
	};
}
