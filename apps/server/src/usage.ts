import {
	CodexQuotaReader,
	type CodexTokenState,
	claudeTokenReader,
	codexLogDirs,
	codexTokenReader,
	type Glance,
	glance,
	type LogSource,
	type ModelTokens,
	readClaudeUsage,
	readCodexUsage,
	readTokensByModel,
	type TokenLogReader,
	type ToolId,
	type ToolUsage,
} from "@ai-usage-monitor/core";

export interface ToolView {
	usage: ToolUsage;
	/** The window that runs out first, or `null` when there is no data. */
	glance: Glance | null;
	/**
	 * Tokens by model, today and this week; empty when the logs have none.
	 * `null` when the logs couldn't be read (e.g. no permission).
	 */
	tokens: ModelTokens[] | null;
}

/** What `/api/usage` returns and each live update carries. */
export interface UsagePayload {
	/** When the server read the sources (Unix seconds). */
	generatedAt: number;
	tools: Record<ToolId, ToolView>;
}

export interface UsageSources {
	files: LogSource;
	/** Folder holding the Claude snapshot (`~/.cache/ai-usage-monitor`). */
	snapshotDir: string;
	/** `$CODEX_HOME` or `~/.codex`. */
	codexHome: string;
	/** Claude Code's session logs (`~/.claude/projects`). */
	claudeProjectsDir: string;
}

/** Reads both tools' usage at time `now` (Unix seconds). */
export type UsageReader = (now: number) => Promise<UsagePayload>;

async function tokensOrNull<S>(
	reader: TokenLogReader<S>,
	dirs: readonly string[],
	now: number,
): Promise<ModelTokens[] | null> {
	try {
		return await readTokensByModel(reader, dirs, now);
	} catch {
		// Token counts are extra: failing to read them must not hide the quota.
		return null;
	}
}

/**
 * A reader of both tools' usage. It keeps the parsed session logs between
 * calls, so each call reads only what the tools logged since the last one:
 * create it once and reuse it.
 */
export function usageReader(sources: UsageSources): UsageReader {
	const claudeTokens: TokenLogReader<null> = claudeTokenReader(sources.files);
	const codexTokens: TokenLogReader<CodexTokenState> = codexTokenReader(
		sources.files,
	);
	const codexQuota = new CodexQuotaReader(sources.files);
	return async (now) => {
		const [claude, codex, claudeRows, codexRows] = await Promise.all([
			readClaudeUsage(sources.files, sources.snapshotDir, now),
			readCodexUsage(codexQuota, sources.codexHome, now),
			tokensOrNull(claudeTokens, [sources.claudeProjectsDir], now),
			tokensOrNull(codexTokens, codexLogDirs(sources.codexHome), now),
		]);
		return {
			generatedAt: now,
			tools: {
				claude: { usage: claude, glance: glance(claude), tokens: claudeRows },
				codex: { usage: codex, glance: glance(codex), tokens: codexRows },
			},
		};
	};
}

/**
 * Wraps a reader so concurrent callers share one read in flight instead of
 * each reading the sources again.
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
