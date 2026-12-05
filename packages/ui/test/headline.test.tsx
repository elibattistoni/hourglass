import {
	type QuotaReading,
	type ToolId,
	type ToolUsage,
	toToolUsage,
} from "@ai-usage-monitor/core";
import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Connection } from "../src/connection";
import { headline, urgentLimits } from "../src/headline";
import {
	at,
	READINGS,
	SAMPLE_NOW,
	type SampleName,
	sampleSnapshot,
} from "../src/samples";
import { tabTitle, toolsAt } from "../src/UsageMonitor";
import { LIVE, renderMonitor, text } from "./helpers";

const tools = (
	claude: SampleName | "no-source" = "claudeOk",
	codex: SampleName | "no-source" = "codexLow",
) => toolsAt(sampleSnapshot(claude, codex), SAMPLE_NOW);

/** Both tools from custom readings, at the sample time. */
function custom(
	claude: QuotaReading,
	codex: QuotaReading = READINGS.codexOut,
): Record<ToolId, ToolUsage> {
	return {
		claude: toToolUsage("claude", claude, SAMPLE_NOW),
		codex: toToolUsage("codex", codex, SAMPLE_NOW),
	};
}

const claudeAt = (fiveHour: number, weekly: number): QuotaReading => ({
	capturedAt: at(1, 13, 13),
	plan: null,
	windows: {
		fiveHour: { usedPercent: fiveHour, resetsAt: at(1, 15, 28) },
		weekly: { usedPercent: weekly, resetsAt: at(2, 16, 0) },
	},
});

describe("headline", () => {
	it("names the most urgent limit, its numbers, and the next one", () => {
		expect(headline(tools("claudeWeekAlmostOut"), LIVE, SAMPLE_NOW)).toEqual({
			title: "Claude Code’s weekly limit is almost out.",
			line: "9% left, resets Wed 16:00. Codex’s 5-hour limit is low too: 22% left, resets in 1h 25m.",
		});
	});

	it("one limit low: its sentence and numbers only", () => {
		expect(headline(tools(), LIVE, SAMPLE_NOW)).toEqual({
			title: "Codex’s 5-hour limit is running low.",
			line: "22% left, resets in 1h 25m.",
		});
	});

	it("a limit reached comes first, and counts the rest", () => {
		expect(
			headline(tools("claudeWeekAlmostOut", "codexOut"), LIVE, SAMPLE_NOW),
		).toEqual({
			title: "Codex has reached its 5-hour limit.",
			line: "It resets in 48m. Codex’s weekly limit is almost out too: 8% left, resets Mon 09:00. 1 more limit needs attention.",
		});
		expect(headline(custom(claudeAt(80, 95)), LIVE, SAMPLE_NOW).line).toBe(
			"It resets in 48m. Claude Code’s weekly limit is almost out too: 5% left, resets Wed 16:00. 2 more limits need attention.",
		);
	});

	it("says so when a reached limit's reset time is unknown", () => {
		const codex = {
			...READINGS.codexOut,
			windows: {
				fiveHour: { usedPercent: 100, resetsAt: null },
				weekly: { usedPercent: 10, resetsAt: at(7, 9, 0) },
			},
		};
		expect(headline(custom(claudeAt(1, 1), codex), LIVE, SAMPLE_NOW)).toEqual({
			title: "Codex has reached its 5-hour limit.",
			line: "Reset time unknown.",
		});
		const low = {
			...codex,
			windows: {
				...codex.windows,
				fiveHour: { usedPercent: 80, resetsAt: null },
			},
		};
		expect(headline(custom(claudeAt(1, 1), low), LIVE, SAMPLE_NOW).line).toBe(
			"20% left, reset time unknown.",
		);
	});

	it("says there is room when no limit is at a level", () => {
		expect(headline(tools("claudeOk", "codexHalf"), LIVE, SAMPLE_NOW)).toEqual({
			title: "Room on every limit.",
			line: null,
		});
		// A reset counts as room: its numbers before the reset are gone.
		expect(
			headline(tools("claudeOk", "codexReset"), LIVE, SAMPLE_NOW).title,
		).toBe("Room on every limit.");
	});

	it("keeps old data's level: the card keeps its level word too", () => {
		expect(
			headline(tools("claudeStale", "codexStaleLow"), LIVE, SAMPLE_NOW).title,
		).toBe("Codex’s 5-hour limit is running low.");
	});

	it.each<[string, Record<ToolId, ToolUsage> | null, Connection]>([
		["connecting", null, { state: "connecting", slow: false }],
		[
			"disconnected, even with numbers",
			tools("claudeWeekAlmostOut"),
			{ state: "disconnected", lastMessageAt: SAMPLE_NOW, retryAt: null },
		],
		["no tool with data", tools("no-source", "no-source"), LIVE],
	])("is just Usage limits when %s", (_, t, connection) => {
		expect(headline(t, connection, SAMPLE_NOW)).toEqual({
			title: "Usage limits",
			line: null,
		});
	});
});

describe("urgentLimits", () => {
	const order = (t: Record<ToolId, ToolUsage>) =>
		urgentLimits(t).map((l) => `${l.tool} ${l.kind} ${l.level} ${l.shown}`);

	it("ranks by level, then by least left", () => {
		expect(order(custom(claudeAt(80, 95)))).toEqual([
			"codex fiveHour out 100",
			"claude weekly critical 95",
			"codex weekly critical 92",
			"claude fiveHour low 80",
		]);
	});

	it("keeps page order on a tie", () => {
		const codex = {
			...READINGS.codexLow,
			windows: {
				fiveHour: { usedPercent: 80, resetsAt: at(1, 14, 40) },
				weekly: { usedPercent: 80, resetsAt: at(5, 21, 12) },
			},
		};
		expect(order(custom(claudeAt(80, 10), codex))).toEqual([
			"claude fiveHour low 80",
			"codex fiveHour low 80",
			"codex weekly low 80",
		]);
	});
});

describe("glance title", () => {
	it("shows the sentence as the h1 and the numbers below it", () => {
		const { container } = renderMonitor({
			snapshot: sampleSnapshot("claudeWeekAlmostOut", "codexLow"),
		});
		expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
			"Claude Code’s weekly limit is almost out.",
		);
		expect(text(container.querySelector(".headline-line") as Element)).toBe(
			"9% left, resets Wed 16:00. Codex’s 5-hour limit is low too: 22% left, resets in 1h 25m.",
		);
	});

	it("has no line below Usage limits or Room on every limit", () => {
		const { container, rerenderWith } = renderMonitor({
			snapshot: sampleSnapshot("claudeOk", "codexHalf"),
		});
		expect(container.querySelector(".headline-line")).toBeNull();
		rerenderWith({
			snapshot: null,
			connection: { state: "connecting", slow: false },
		});
		expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
			"Usage limits",
		);
		expect(container.querySelector(".headline-line")).toBeNull();
	});

	it("leaves the tab title as it was: page order, short names", () => {
		expect(tabTitle(tools("claudeWeekAlmostOut", "codexOut"))).toBe(
			"Claude Code week almost out · Codex 5h limit reached · Codex week almost out · Usage limits",
		);
	});
});

describe("announcing the title", () => {
	const region = (container: HTMLElement) =>
		container.querySelector('[aria-live="polite"]') as HTMLElement;

	it("holds the sentence, not the line with its countdown", () => {
		const { container } = renderMonitor({
			snapshot: sampleSnapshot("claudeWeekAlmostOut", "codexLow"),
		});
		expect(region(container).textContent).toBe(
			"Claude Code’s weekly limit is almost out.",
		);
		// Not a second status region: the connection keeps the only one.
		expect(screen.getAllByRole("status")).toHaveLength(1);
	});

	it("changes when a limit changes level, and only then", () => {
		const { container, rerenderWith } = renderMonitor();
		const el = region(container);
		expect(el.textContent).toBe("Codex’s 5-hour limit is running low.");
		// A minute later: the countdown moved, the sentence didn't.
		rerenderWith({ now: SAMPLE_NOW + 60 });
		expect(el.textContent).toBe("Codex’s 5-hour limit is running low.");
		rerenderWith({ snapshot: sampleSnapshot("claudeOk", "codexOut") });
		expect(region(container)).toBe(el);
		expect(el.textContent).toBe("Codex has reached its 5-hour limit.");
	});

	it("stays in the detail view, with the same text, so switching views is silent", () => {
		const { container, rerenderWith } = renderMonitor();
		const el = region(container);
		rerenderWith({ view: "codex" });
		expect(region(container)).toBe(el);
		expect(el.textContent).toBe("Codex’s 5-hour limit is running low.");
	});

	it("is empty while the title is just Usage limits", () => {
		const { container } = renderMonitor({
			snapshot: null,
			connection: { state: "connecting", slow: false },
		});
		expect(region(container).textContent).toBe("");
	});
});
