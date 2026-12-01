/** Fixed wording. See docs/ui-design.md for where each text appears. */
import type { ToolId, WindowKind } from "@ai-usage-monitor/core";

export const TOOL_IDS: readonly ToolId[] = ["claude", "codex"];

export const TOOL_NAME: Record<ToolId, string> = {
	claude: "Claude",
	codex: "Codex",
};

/** The program whose replies bring new numbers. */
export const REPLIER: Record<ToolId, string> = {
	claude: "Claude Code",
	codex: "Codex",
};

/** Row labels on a card. */
export const ROW_LABEL: Record<WindowKind, string> = {
	fiveHour: "5 hours",
	weekly: "Week",
};

/** Panel labels in the detail view. */
export const LIMIT_LABEL: Record<WindowKind, string> = {
	fiveHour: "5-hour limit",
	weekly: "Weekly limit",
};

/** Short names for the tab title, e.g. "Codex 5h low". */
export const SHORT_LABEL: Record<WindowKind, string> = {
	fiveHour: "5h",
	weekly: "week",
};

export const APP_TITLE = "AI usage";

export const SERVER_START_COMMAND =
	"pnpm --filter @ai-usage-monitor/server start";
