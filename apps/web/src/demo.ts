/**
 * Fake data for the demo build (`--mode demo`), relative to the time the page
 * opens, so the reset times always look current. Claude is fine; Codex's
 * 5-hour limit is low.
 */
import { toToolUsage } from "@ai-usage-monitor/core";
import type { TokenRow, UsageSnapshot } from "@ai-usage-monitor/ui";

const MIN = 60;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export function demoSnapshot(now: number): UsageSnapshot {
	return {
		generatedAt: now,
		tools: {
			claude: toToolUsage(
				"claude",
				{
					capturedAt: now - 2 * MIN,
					plan: null,
					windows: {
						fiveHour: { usedPercent: 9, resetsAt: now + 2 * HOUR + 14 * MIN },
						weekly: { usedPercent: 40.2, resetsAt: now + DAY + 3 * HOUR },
					},
				},
				now,
			),
			codex: toToolUsage(
				"codex",
				{
					capturedAt: now - 14 * MIN,
					plan: "plus",
					windows: {
						fiveHour: { usedPercent: 77.6, resetsAt: now + HOUR + 25 * MIN },
						weekly: { usedPercent: 35.2, resetsAt: now + 4 * DAY + 8 * HOUR },
					},
				},
				now,
			),
		},
	};
}

export const DEMO_TOKENS: { claude: TokenRow[]; codex: TokenRow[] } = {
	claude: [
		{ model: "Opus 5.5", today: 1_240_000, week: 8_900_000 },
		{ model: "Sonnet 5.5", today: 310_000, week: 2_100_000 },
		{ model: "Haiku 5.5", today: 12_400, week: 140_000 },
	],
	codex: [],
};
