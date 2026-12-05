/**
 * Sample data for every state, the same as the mockup's
 * (docs/ui-mockup.html): Tuesday 1 December 2026, 13:15 local time. Used by
 * the component tests and the web app's dev-only gallery; not by the app.
 */
import {
	type QuotaReading,
	type ToolId,
	type ToolUsage,
	toToolUsage,
	type UnavailableReason,
} from "@ai-usage-monitor/core";
import type { TokenRow } from "./detail";
import type { UsageSnapshot } from "./snapshot";

/** Unix seconds for a local time in December 2026. */
export const at = (day: number, hour: number, minute: number): number =>
	Math.floor(new Date(2026, 11, day, hour, minute).getTime() / 1000);

export const SAMPLE_NOW = at(1, 13, 15);

export const READINGS = {
	claudeOk: {
		capturedAt: at(1, 13, 13),
		plan: null,
		windows: {
			fiveHour: { usedPercent: 9, resetsAt: at(1, 15, 29) },
			weekly: { usedPercent: 41, resetsAt: at(2, 16, 0) },
		},
	},
	codexLow: {
		capturedAt: at(1, 13, 1),
		plan: "plus",
		windows: {
			fiveHour: { usedPercent: 77.6, resetsAt: at(1, 14, 40) },
			weekly: { usedPercent: 35.2, resetsAt: at(5, 21, 12) },
		},
	},
	claudeStale: {
		capturedAt: at(1, 10, 2),
		plan: null,
		windows: {
			fiveHour: { usedPercent: 30, resetsAt: at(1, 14, 0) },
			weekly: { usedPercent: 41, resetsAt: at(2, 16, 0) },
		},
	},
	codexReset: {
		capturedAt: at(1, 12, 20),
		plan: "plus",
		windows: {
			fiveHour: { usedPercent: 64, resetsAt: at(1, 12, 40) },
			weekly: { usedPercent: 52.3, resetsAt: at(5, 21, 12) },
		},
	},
	codexOut: {
		capturedAt: at(1, 13, 10),
		plan: "plus",
		windows: {
			fiveHour: { usedPercent: 100, resetsAt: at(1, 14, 3) },
			weekly: { usedPercent: 91.5, resetsAt: at(7, 9, 0) },
		},
	},
	codexStaleLow: {
		capturedAt: at(1, 11, 40),
		plan: "plus",
		windows: {
			fiveHour: { usedPercent: 81, resetsAt: at(1, 14, 40) },
			weekly: { usedPercent: 35.2, resetsAt: at(5, 21, 12) },
		},
	},
	/** The design review's example: the weekly limit almost out. */
	claudeWeekAlmostOut: {
		capturedAt: at(1, 13, 13),
		plan: null,
		windows: {
			fiveHour: { usedPercent: 24, resetsAt: at(1, 15, 28) },
			weekly: { usedPercent: 91, resetsAt: at(2, 16, 0) },
		},
	},
	/** A known value without a reset time: no pace mark. */
	claudeNoReset: {
		capturedAt: at(1, 13, 13),
		plan: null,
		windows: {
			fiveHour: { usedPercent: 9, resetsAt: null },
			weekly: { usedPercent: 41, resetsAt: null },
		},
	},
	codexHalf: {
		capturedAt: at(1, 13, 14),
		plan: "plus",
		windows: { fiveHour: { usedPercent: 40, resetsAt: at(1, 16, 10) } },
	},
} satisfies Record<string, QuotaReading>;

export type SampleName = keyof typeof READINGS;

/** One tool's usage at the sample time, from a named reading or a reason. */
export function sampleUsage(
	tool: ToolId,
	reading: SampleName | UnavailableReason,
	now = SAMPLE_NOW,
): ToolUsage {
	if (reading === "no-source" || reading === "no-quota-data") {
		return toToolUsage(tool, reading, now);
	}
	return toToolUsage(tool, READINGS[reading], now);
}

export function sampleSnapshot(
	claude: SampleName | UnavailableReason = "claudeOk",
	codex: SampleName | UnavailableReason = "codexLow",
	now = SAMPLE_NOW,
): UsageSnapshot {
	return {
		generatedAt: now,
		tools: {
			claude: sampleUsage("claude", claude, now),
			codex: sampleUsage("codex", codex, now),
		},
	};
}

export const SAMPLE_TOKENS: Record<ToolId, TokenRow[]> = {
	claude: [
		{ model: "Opus 5.5", today: 1_240_000, week: 8_900_000 },
		{ model: "Sonnet 5.5", today: 310_000, week: 2_100_000 },
		{ model: "Haiku 5.5", today: 12_400, week: 140_000 },
	],
	codex: [],
};
