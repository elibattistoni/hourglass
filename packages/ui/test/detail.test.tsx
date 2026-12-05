import { toToolUsage } from "@ai-usage-monitor/core";
import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { READINGS, SAMPLE_NOW, sampleSnapshot } from "../src/samples";
import { renderMonitor, text } from "./helpers";

function panels(container: HTMLElement): HTMLElement[] {
	return [...container.querySelectorAll<HTMLElement>(".lim")];
}

function facts(container: HTMLElement): Record<string, string> {
	const out: Record<string, string> = {};
	for (const dt of container.querySelectorAll("dl.facts dt")) {
		const dd = dt.nextElementSibling;
		out[dt.textContent ?? ""] = dd === null ? "" : text(dd);
	}
	return out;
}

describe("detail view", () => {
	it("shows the title, Back, both limits as bars with the exact reset", () => {
		const { container } = renderMonitor({ view: "claude" });
		expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
			"Claude Code usage",
		);
		expect(screen.getByRole("button", { name: "Back" })).toBeDefined();
		// No "Usage limits" header in the detail view.
		expect(container.querySelector(".apphead")).toBeNull();
		expect(panels(container).map(text)).toEqual([
			"5-hour limit 9% used 91% left Resets in 2h 14m (today, 15:29)",
			"Weekly limit 41% used 59% left Resets in 1d 2h (tomorrow, 16:00)",
		]);
		const bars = [...container.querySelectorAll<HTMLElement>(".bar > .fill")];
		expect(bars.map((b) => b.style.width)).toEqual(["9%", "41%"]);
		expect(container.querySelector(".bar")?.getAttribute("aria-hidden")).toBe(
			"true",
		);
	});

	it("says where the data comes from in the caller's words when given them", () => {
		const { container, rerenderWith } = renderMonitor({
			view: "codex",
			sources: { codex: "Made up by a demo." },
		});
		expect(facts(container).Source).toBe("Made up by a demo.");
		// Another tool keeps its own source.
		rerenderWith({ view: "claude" });
		expect(facts(container).Source).toMatch(/^From Claude Code’s status line/);
	});

	it("shows when and where the data comes from", () => {
		const { container } = renderMonitor({ view: "claude" });
		expect(facts(container)).toEqual({
			Captured: "today, 13:13 · 2 min ago",
			Plan: "not reported",
			Source:
				"From Claude Code’s status line. The reading updates after Claude Code replies. Use on claude.ai or another computer shows up in the next reading after that.",
		});
		expect(container.querySelector(".from strong")?.textContent).toBe(
			"The reading updates after Claude Code replies.",
		);
		expect(
			[...container.querySelectorAll(".section-label")].map(
				(h) => h.textContent,
			),
		).toEqual(["Limits", "Data source", "Tokens by model"]);
	});

	it("names Codex's source and plan, and the level word", () => {
		const { container } = renderMonitor({ view: "codex" });
		expect(facts(container).Plan).toBe("plus");
		expect(facts(container).Source).toBe(
			"From Codex’s session logs. The reading updates after Codex replies. Use in ChatGPT or on another computer shows up in the next reading after that.",
		);
		expect(text(panels(container)[0] as HTMLElement)).toBe(
			"5-hour limit Low remaining 78% used 22% left Resets in 1h 25m (today, 14:40)",
		);
	});

	it("lists tokens by model with compact numbers, exact ones on hover and focus, and a total", () => {
		const { container } = renderMonitor({ view: "claude" });
		const rows = [...container.querySelectorAll(".tok tbody tr")].map((r) =>
			[...r.querySelectorAll("td")].map(
				(td) => td.querySelector(".tip-target")?.textContent ?? td.textContent,
			),
		);
		expect(rows).toEqual([
			["Opus 5.5", "1.24M", "8.9M"],
			["Sonnet 5.5", "310k", "2.1M"],
			["Haiku 5.5", "12.4k", "140k"],
			["Total", "1.56M", "11.1M"],
		]);
		const firstCell = container.querySelector(".tok tbody td:nth-child(2)");
		const target = firstCell?.querySelector(".tip-target") as HTMLElement;
		expect(target.tabIndex).toBe(0);
		fireEvent.focus(target);
		expect(firstCell?.querySelector("[role=tooltip]")?.textContent).toBe(
			"1,240,000",
		);
		expect(
			firstCell?.querySelector("[role=tooltip]")?.hasAttribute("data-open"),
		).toBe(true);
		const shares = [
			...container.querySelectorAll<HTMLElement>(".tok .share"),
		].map((s) => s.style.width);
		expect(shares).toEqual(["80%", "19%", "1%"]);
	});

	it("says honestly when this build has no token counts at all", () => {
		const { container } = renderMonitor({ view: "claude", tokens: {} });
		const sections = [...container.querySelectorAll("section")];
		expect(text(sections[2] as HTMLElement)).toBe(
			"Tokens by model Token counts couldn’t be read.",
		);
	});

	it("shows the empty state when the source has no token counts yet", () => {
		const { container } = renderMonitor({ view: "codex" });
		const sections = [...container.querySelectorAll("section")];
		expect(text(sections[2] as HTMLElement)).toBe(
			"Tokens by model No token counts yet Token counts per model appear here once Codex has been used today.",
		);
		expect(container.querySelector(".tok")).toBeNull();
	});

	it("takes what's left from the shown number, so the two add up to 100", () => {
		const snapshot = sampleSnapshot();
		snapshot.tools.claude = toToolUsage(
			"claude",
			{
				...READINGS.claudeOk,
				windows: {
					...READINGS.claudeOk.windows,
					weekly: {
						usedPercent: 40.2,
						resetsAt: READINGS.claudeOk.windows.weekly.resetsAt,
					},
				},
			},
			SAMPLE_NOW,
		);
		const { container } = renderMonitor({ view: "claude", snapshot });
		expect(text(panels(container)[1] as HTMLElement)).toBe(
			"Weekly limit 41% used 59% left Resets in 1d 2h (tomorrow, 16:00)",
		);
	});

	it("stale: level word kept, Old data next to Captured", () => {
		const { container } = renderMonitor({
			view: "codex",
			snapshot: sampleSnapshot("claudeOk", "codexStaleLow"),
		});
		expect(facts(container).Captured).toBe("today, 11:40 · 1 h ago Old data");
		expect(container.querySelector("dd .chip-old")).not.toBeNull();
		const first = panels(container)[0] as HTMLElement;
		expect(text(first)).toBe(
			"5-hour limit Low remaining 81% used 19% left Resets in 1h 25m (today, 14:40)",
		);
		expect(first.querySelector(".lrow")?.classList).toContain("is-stale");
	});

	it("reset: says when it reset", () => {
		const { container } = renderMonitor({
			view: "codex",
			snapshot: sampleSnapshot("claudeOk", "codexReset"),
		});
		expect(text(panels(container)[0] as HTMLElement)).toBe(
			"5-hour limit Reset 0% used 100% left Reset today, 12:40. New numbers come with the next reply.",
		);
	});

	it("one limit missing: no data and why", () => {
		const { container } = renderMonitor({
			view: "codex",
			snapshot: sampleSnapshot("claudeOk", "codexHalf"),
		});
		const weekly = panels(container)[1] as HTMLElement;
		expect(text(weekly)).toBe(
			"Weekly limit No data The last reading had no value for this limit.",
		);
		expect(weekly.querySelector(".lrow")?.classList).toContain(
			"st-unavailable",
		);
		expect(weekly.querySelector(".bar > .fill")).toBeNull();
	});

	it("unavailable: the reason instead of the limits, dashes for the data", () => {
		const { container } = renderMonitor({
			view: "claude",
			snapshot: sampleSnapshot("no-quota-data", "codexLow"),
		});
		expect(panels(container)).toHaveLength(0);
		expect(container.querySelector(".empty b")?.textContent).toBe(
			"No limit data yet",
		);
		expect(facts(container).Captured).toBe("–");
		expect(facts(container).Plan).toBe("–");
	});

	it("connecting: placeholders in the shape of the limits", () => {
		const { container } = renderMonitor({
			view: "codex",
			snapshot: null,
			connection: { state: "connecting", slow: false },
		});
		expect(panels(container)).toHaveLength(2);
		expect(container.querySelectorAll(".lim .skel").length).toBeGreaterThan(0);
		expect(text(container.querySelector(".conn") as Element)).toBe(
			"Connecting…",
		);
	});

	it("goes back with the Back button", () => {
		const onBack = vi.fn();
		renderMonitor({ view: "claude", onBack });
		fireEvent.click(screen.getByRole("button", { name: "Back" }));
		expect(onBack).toHaveBeenCalledTimes(1);
	});
});

describe("moving between views", () => {
	it("focuses Back when a detail view opens, and that tool's Details when it closes", () => {
		const { rerenderWith } = renderMonitor();
		rerenderWith({ view: "codex" });
		expect(document.activeElement?.textContent).toBe("‹ Back");
		rerenderWith({ view: "glance" });
		expect(document.activeElement?.getAttribute("data-open")).toBe("codex");
	});

	it("focuses the page heading when Back runs before any data (no Details yet)", () => {
		// Codex review, PR #8: focus used to fall to the document body.
		const { rerenderWith } = renderMonitor({
			view: "codex",
			snapshot: null,
			connection: { state: "connecting", slow: false },
		});
		rerenderWith({ view: "glance" });
		expect(document.activeElement?.tagName).toBe("H1");
		expect(document.activeElement?.textContent).toBe("Usage limits");
		expect((document.activeElement as HTMLElement).tabIndex).toBe(-1);
	});

	it("doesn't move focus on the first render or on data updates", () => {
		const { rerenderWith } = renderMonitor({ view: "claude" });
		expect(document.activeElement).toBe(document.body);
		rerenderWith({ view: "claude", now: 1 + 1_796_000_000 });
		expect(document.activeElement).toBe(document.body);
	});
});
