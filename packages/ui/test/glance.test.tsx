import { toToolUsage } from "@ai-usage-monitor/core";
import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { at, READINGS, SAMPLE_NOW, sampleSnapshot } from "../src/samples";
import { card, renderMonitor, rows, text } from "./helpers";

/** The ring arcs and tracks for one card, outer (5 hours) first. */
function ring(cardEl: HTMLElement) {
	const svg = cardEl.querySelector("svg.ring");
	if (svg === null) return null;
	const at42 = (cls: string, r: string) =>
		svg.querySelector(`circle.${cls}[r="${r}"]`);
	return {
		svg,
		outerArc: at42("arc", "42"),
		innerArc: at42("arc", "29"),
		dotted: svg.querySelectorAll("circle.track-none"),
		edges: svg.querySelectorAll("circle.edge"),
	};
}

describe("glance view, live", () => {
	it("shows both tools, Claude first, with both limits", () => {
		const { container } = renderMonitor();
		const names = [...container.querySelectorAll(".card h2")].map(
			(h) => h.textContent,
		);
		expect(names).toEqual(["Claude", "Codex"]);
		const claude = rows(card(container, "Claude")).map(text);
		expect(claude).toEqual([
			"5-hour limit 9% used resets in 2h 14m",
			"Weekly limit 41% used resets Wed 16:00",
		]);
		const codex = rows(card(container, "Codex")).map(text);
		expect(codex).toEqual([
			"5-hour limit 78% used Low resets in 1h 25m",
			"Weekly limit 36% used resets Sat 21:12",
		]);
	});

	it("shows the header, plan chip and data age", () => {
		const { container } = renderMonitor();
		expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
			"AI usage",
		);
		expect(screen.getByRole("status").textContent).toBe("Live");
		const codexHead = card(container, "Codex").querySelector(".card-head");
		expect(text(codexHead as Element)).toBe("Codex plus as of 14 min ago");
		const claudeHead = card(container, "Claude").querySelector(".card-head");
		expect(text(claudeHead as Element)).toBe("Claude as of 2 min ago");
	});

	it("draws the rings: outer 5 hours, inner week, dash length = % used", () => {
		const { container } = renderMonitor();
		const r = ring(card(container, "Claude"));
		expect(r?.svg.getAttribute("aria-hidden")).toBe("true");
		expect(r?.outerArc?.getAttribute("stroke-dasharray")).toBe("9 100");
		expect(r?.outerArc?.getAttribute("pathLength")).toBe("100");
		expect(r?.innerArc?.getAttribute("stroke-dasharray")).toBe("41 100");
		// The low 5-hour limit's arc takes the amber level colour.
		const codex = ring(card(container, "Codex"));
		expect(codex?.outerArc?.closest("g")?.classList).toContain("lvl-low");
		expect(codex?.innerArc?.closest("g")?.classList).toContain("k-weekly");
	});

	it("draws a full circle at 100% and the critical level words", () => {
		const { container } = renderMonitor({
			snapshot: sampleSnapshot("claudeOk", "codexOut"),
		});
		const codex = card(container, "Codex");
		expect(ring(codex)?.outerArc?.getAttribute("stroke-dasharray")).toBe(
			"100 100",
		);
		expect(rows(codex).map(text)).toEqual([
			"5-hour limit 100% used Limit reached resets in 48m",
			"Weekly limit 92% used Almost out resets Mon 09:00",
		]);
		expect(rows(codex)[0]?.classList).toContain("lvl-out");
		expect(rows(codex)[1]?.classList).toContain("lvl-critical");
	});

	it("rounds a real fraction above a threshold up into the level", () => {
		const snapshot = sampleSnapshot();
		snapshot.tools.claude = toToolUsage(
			"claude",
			{
				...READINGS.claudeOk,
				windows: {
					...READINGS.claudeOk.windows,
					fiveHour: { usedPercent: 74.0000001, resetsAt: at(1, 15, 29) },
				},
			},
			SAMPLE_NOW,
		);
		const { container } = renderMonitor({ snapshot });
		expect(text(rows(card(container, "Claude"))[0] as HTMLElement)).toBe(
			"5-hour limit 75% used Low resets in 2h 14m",
		);
	});

	it("shows a ring's limit and % used on hover, outlined in its colour", () => {
		const { container } = renderMonitor();
		const codex = card(container, "Codex");
		const groups = codex.querySelectorAll("svg.ring g");
		expect(codex.querySelector(".ring-tip")).toBeNull();
		fireEvent.mouseMove(groups[0] as Element, { clientX: 40, clientY: 30 });
		const tip = codex.querySelector<HTMLElement>(".ring-tip");
		expect(text(tip as HTMLElement)).toBe("5-hour limit 78% used");
		// The low level's amber, set through these classes (styles.css).
		expect(tip?.classList).toContain("lvl-low");
		expect(tip?.style.left).toBe("40px");
		expect(tip?.style.top).toBe("30px");
		fireEvent.mouseMove(groups[1] as Element, { clientX: 50, clientY: 60 });
		expect(text(codex.querySelector(".ring-tip") as HTMLElement)).toBe(
			"Weekly limit 36% used",
		);
		expect(codex.querySelector(".ring-tip")?.classList).toContain("k-weekly");
		fireEvent.mouseLeave(groups[1] as Element);
		expect(codex.querySelector(".ring-tip")).toBeNull();
	});

	it("says no data in the tooltip of a missing limit", () => {
		const { container } = renderMonitor({
			snapshot: sampleSnapshot("claudeOk", "codexHalf"),
		});
		const codex = card(container, "Codex");
		const weekly = codex.querySelectorAll("svg.ring g")[1] as Element;
		fireEvent.mouseMove(weekly, { clientX: 1, clientY: 1 });
		expect(text(codex.querySelector(".ring-tip") as HTMLElement)).toBe(
			"Weekly limit no data",
		);
	});

	it("emphasises the reset time and names its exact time in a tooltip", () => {
		const { container } = renderMonitor();
		const reset = rows(card(container, "Claude"))[1]?.querySelector(".wr");
		expect(reset?.querySelector("strong")?.textContent).toBe("Wed 16:00");
		const target = reset?.querySelector(".tip-target") as HTMLElement;
		const tip = document.getElementById(
			target.getAttribute("aria-describedby") ?? "",
		);
		expect(tip?.getAttribute("role")).toBe("tooltip");
		expect(tip?.textContent).toBe("Wednesday 2 December 2026, 16:00");
		expect(target.tabIndex).toBe(0);
		expect(tip?.hasAttribute("data-open")).toBe(false);
		fireEvent.focus(target);
		expect(tip?.hasAttribute("data-open")).toBe(true);
		fireEvent.keyDown(target, { key: "Escape" });
		expect(tip?.hasAttribute("data-open")).toBe(false);
		fireEvent.mouseEnter(reset as Element);
		expect(tip?.hasAttribute("data-open")).toBe(true);
		fireEvent.mouseLeave(reset as Element);
		expect(tip?.hasAttribute("data-open")).toBe(false);
	});

	it("gives the data age an exact-time tooltip too", () => {
		const { container } = renderMonitor();
		const age = card(container, "Claude").querySelector(".age");
		expect(age?.querySelector("[role=tooltip]")?.textContent).toBe(
			"Tuesday 1 December 2026, 13:13",
		);
	});

	it("opens a tool's details from its own button", () => {
		const onOpen = vi.fn();
		renderMonitor({ onOpen });
		fireEvent.click(screen.getByRole("button", { name: "Details, Codex" }));
		expect(onOpen).toHaveBeenCalledWith("codex");
		expect(onOpen).toHaveBeenCalledTimes(1);
	});

	it("leaves the level-word row out of narrow cards only when no limit has one", () => {
		const { container } = renderMonitor();
		expect(
			card(container, "Claude").querySelector(".lgrid")?.classList,
		).toContain("no-badge");
		expect(
			card(container, "Codex").querySelector(".lgrid")?.classList,
		).not.toContain("no-badge");
	});

	it("inserts server values as text, never as HTML", () => {
		const snapshot = sampleSnapshot();
		snapshot.tools.codex = toToolUsage(
			"codex",
			{ ...READINGS.codexLow, plan: '<img src="x" onerror="alert(1)">' },
			SAMPLE_NOW,
		);
		const { container } = renderMonitor({ snapshot });
		expect(container.querySelector("img")).toBeNull();
		expect(container.querySelector(".chip")?.textContent).toBe(
			'<img src="x" onerror="alert(1)">',
		);
	});
});

describe("glance view, tool and window states", () => {
	it("stale: Old data chip, grey numbers, level words kept, hint", () => {
		const { container } = renderMonitor({
			snapshot: sampleSnapshot("claudeStale", "codexStaleLow"),
		});
		const claude = card(container, "Claude");
		expect(claude.classList).toContain("is-stale");
		expect(text(claude.querySelector(".card-head") as Element)).toBe(
			"Claude Old data as of 3 h ago",
		);
		expect(text(claude.querySelector(".hint") as Element)).toBe(
			"Updates when Claude Code replies.",
		);
		const codex = card(container, "Codex");
		expect(codex.querySelector(".chip-old")?.textContent).toBe("Old data");
		expect(text(rows(codex)[0] as HTMLElement)).toBe(
			"5-hour limit 81% used Low resets in 1h 25m",
		);
		expect(rows(codex)[0]?.classList).toContain("is-stale");
		expect(text(codex.querySelector(".hint") as Element)).toBe(
			"Updates when Codex replies.",
		);
		// Rings keep their colour: arcs are drawn as usual.
		expect(ring(codex)?.outerArc?.getAttribute("stroke-dasharray")).toBe(
			"81 100",
		);
	});

	it("reset: 0% used, an empty ring with edges, a Reset pill, the time it reset", () => {
		const { container } = renderMonitor({
			snapshot: sampleSnapshot("claudeOk", "codexReset"),
		});
		const codex = card(container, "Codex");
		expect(rows(codex).map(text)).toEqual([
			"5-hour limit 0% used Reset reset at 12:40",
			"Weekly limit 53% used resets Sat 21:12",
		]);
		expect(codex.querySelector(".badge")?.classList).toContain("badge-reset");
		const r = ring(codex);
		expect(r?.outerArc).toBeNull();
		expect(r?.edges).toHaveLength(2);
		expect(text(codex.querySelector(".hint") as Element)).toBe(
			"New numbers come with the next reply.",
		);
	});

	it("one limit missing: dotted circle, no data, no reset time", () => {
		const { container } = renderMonitor({
			snapshot: sampleSnapshot("claudeOk", "codexHalf"),
		});
		const codex = card(container, "Codex");
		expect(rows(codex).map(text)).toEqual([
			"5-hour limit 40% used resets in 2h 55m",
			"Weekly limit no data",
		]);
		expect(rows(codex)[1]?.classList).toContain("st-unavailable");
		const r = ring(codex);
		expect(r?.dotted).toHaveLength(1);
		expect(r?.dotted[0]?.getAttribute("r")).toBe("29");
		expect(r?.innerArc).toBeNull();
	});

	it("shows reset time unknown without a tooltip", () => {
		const snapshot = sampleSnapshot();
		snapshot.tools.claude = toToolUsage(
			"claude",
			{
				...READINGS.claudeOk,
				windows: {
					...READINGS.claudeOk.windows,
					fiveHour: { usedPercent: 9, resetsAt: null },
				},
			},
			SAMPLE_NOW,
		);
		const { container } = renderMonitor({ snapshot });
		const row = rows(card(container, "Claude"))[0] as HTMLElement;
		expect(text(row)).toBe("5-hour limit 9% used reset time unknown");
		expect(row.querySelector("[role=tooltip]")).toBeNull();
	});

	it.each([
		[
			"claude",
			"no-source",
			"Claude limits not set up",
			"The status-line script saves them. Add it once (README, “Status line”); numbers appear after Claude Code’s next reply.",
		],
		[
			"claude",
			"no-quota-data",
			"No limit data yet",
			"Claude Code reports limits after the first reply in a session, on Pro, Max and Ultra.",
		],
		[
			"codex",
			"no-source",
			"No Codex data on this computer",
			"No session logs in ~/.codex. Use Codex once, or set CODEX_HOME.",
		],
		[
			"codex",
			"no-quota-data",
			"No limit data in the Codex logs yet",
			"They arrive with Codex’s next reply.",
		],
	] as const)(
		"unavailable %s %s: says why, no rings, keeps Details",
		(tool, reason, title, body) => {
			const snapshot =
				tool === "claude"
					? sampleSnapshot(reason, "codexLow")
					: sampleSnapshot("claudeOk", reason);
			const { container } = renderMonitor({ snapshot });
			const el = card(container, tool === "claude" ? "Claude" : "Codex");
			expect(el.querySelector(".empty b")?.textContent).toBe(title);
			expect(text(el.querySelector(".empty p") as Element)).toBe(body);
			expect(el.querySelector("svg.ring")).toBeNull();
			expect(el.querySelector(".age")).toBeNull();
			expect(el.querySelector("[data-open]")).not.toBeNull();
		},
	);
});

describe("glance view, as time passes", () => {
	it("updates relative times from now", () => {
		const { container, rerenderWith } = renderMonitor();
		rerenderWith({ now: SAMPLE_NOW + 30 * 60 });
		const claude = card(container, "Claude");
		expect(text(rows(claude)[0] as HTMLElement)).toBe(
			"5-hour limit 9% used resets in 1h 44m",
		);
		expect(text(claude.querySelector(".age") as Element)).toBe(
			"as of 32 min ago",
		);
	});

	it("turns a window into reset when its time passes, without new data", () => {
		const { container, rerenderWith } = renderMonitor({
			snapshot: sampleSnapshot("claudeOk", "codexOut"),
		});
		rerenderWith({ now: at(1, 14, 3) });
		const codex = card(container, "Codex");
		expect(text(rows(codex)[0] as HTMLElement)).toBe(
			"5-hour limit 0% used Reset reset at 14:03",
		);
	});

	it("turns the data stale after an hour, without new data", () => {
		const { container, rerenderWith } = renderMonitor();
		rerenderWith({ now: at(1, 14, 14) });
		const claude = card(container, "Claude");
		expect(claude.querySelector(".chip-old")).not.toBeNull();
		expect(text(claude.querySelector(".age") as Element)).toBe("as of 1 h ago");
	});
});
