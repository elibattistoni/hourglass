import { toToolUsage } from "@ai-usage-monitor/core";
import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { at, READINGS, SAMPLE_NOW, sampleSnapshot } from "../src/samples";
import { card, renderMonitor, text } from "./helpers";

/** A card's limit rows, 5-hour first. */
function rows(cardEl: HTMLElement): HTMLElement[] {
	return [...cardEl.querySelectorAll<HTMLElement>(".lrow")];
}

/** The filled part's width of each row's bar, or null without a fill. */
function fills(cardEl: HTMLElement): (string | null)[] {
	return rows(cardEl).map(
		(r) => r.querySelector<HTMLElement>(".bar > .fill")?.style.width ?? null,
	);
}

describe("glance view, live", () => {
	it("shows both tools, Claude Code first, each with its two limits as rows", () => {
		const { container } = renderMonitor();
		const names = [...container.querySelectorAll(".card h2")].map(
			(h) => h.textContent,
		);
		expect(names).toEqual(["Claude Code", "Codex"]);
		expect(rows(card(container, "Claude Code")).map(text)).toEqual([
			"5-hour limit 9% used 91% left Resets in 2h 14m",
			"Weekly limit 41% used 59% left Resets Wed 16:00",
		]);
		expect(rows(card(container, "Codex")).map(text)).toEqual([
			"5-hour limit Low remaining 78% used 22% left Resets in 1h 25m",
			"Weekly limit 36% used 64% left Resets Sat 21:12",
		]);
	});

	it("shows the title, the connection, plan chip and capture time", () => {
		const { container } = renderMonitor();
		expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
			"Codex’s 5-hour limit is running low.",
		);
		expect(text(container.querySelector(".headline-line") as Element)).toBe(
			"22% left, resets in 1h 25m.",
		);
		expect(text(container.querySelector(".conn") as Element)).toBe("Connected");
		expect(screen.getByRole("status").textContent).toBe("Connected.");
		expect(
			text(card(container, "Codex").querySelector(".card-head") as Element),
		).toBe("Codex plus Captured 14 min ago");
		expect(
			text(
				card(container, "Claude Code").querySelector(".card-head") as Element,
			),
		).toBe("Claude Code Captured 2 min ago");
	});

	it("names Hourglass above the title, with a decorative mark", () => {
		const { container } = renderMonitor();
		const brand = container.querySelector(".apphead .brand") as Element;
		expect(text(brand)).toBe("Hourglass · Usage limits");
		expect(brand.querySelector("svg")?.getAttribute("aria-hidden")).toBe(
			"true",
		);
		// Before the heading, so it reads as "Hourglass · Usage limits", then the answer.
		const h1 = screen.getByRole("heading", { level: 1 });
		expect(
			brand.compareDocumentPosition(h1) & Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
	});

	it("draws bars of the same length, filled with the % used; decorative", () => {
		const { container } = renderMonitor();
		const claude = card(container, "Claude Code");
		expect(fills(claude)).toEqual(["9%", "41%"]);
		expect(fills(card(container, "Codex"))).toEqual(["78%", "36%"]);
		for (const bar of claude.querySelectorAll(".bar")) {
			expect(bar.getAttribute("aria-hidden")).toBe("true");
		}
		// No rings any more.
		expect(container.querySelector("svg.ring")).toBeNull();
	});

	it("colours only the row that needs attention", () => {
		const { container } = renderMonitor();
		const [fiveHour, weekly] = rows(card(container, "Codex"));
		expect(fiveHour?.classList).toContain("lvl-low");
		expect(weekly?.classList).toContain("lvl-ok");
		for (const r of rows(card(container, "Claude Code"))) {
			expect(r.classList).toContain("lvl-ok");
		}
	});

	it("fills the whole bar at 100%, with the critical level words", () => {
		const { container } = renderMonitor({
			snapshot: sampleSnapshot("claudeOk", "codexOut"),
		});
		const codex = card(container, "Codex");
		expect(fills(codex)).toEqual(["100%", "92%"]);
		expect(rows(codex).map(text)).toEqual([
			"5-hour limit Limit reached 100% used 0% left Resets in 48m",
			"Weekly limit Almost out 92% used 8% left Resets Mon 09:00",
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
		expect(text(rows(card(container, "Claude Code"))[0] as HTMLElement)).toBe(
			"5-hour limit Low remaining 75% used 25% left Resets in 2h 14m",
		);
	});

	it("names the exact reset time in a tooltip, on focus and hover", () => {
		const { container } = renderMonitor();
		const reset = rows(card(container, "Claude Code"))[1]?.querySelector(".wr");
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
		fireEvent.blur(target);
		fireEvent.mouseEnter(reset as Element);
		expect(tip?.hasAttribute("data-open")).toBe(true);
		fireEvent.mouseLeave(reset as Element);
		expect(tip?.hasAttribute("data-open")).toBe(false);
	});

	it("gives the capture time an exact-time tooltip too", () => {
		const { container } = renderMonitor();
		const age = card(container, "Claude Code").querySelector(".age");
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
		expect(
			screen.getByRole("button", { name: "Details, Claude Code" }),
		).toBeDefined();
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
	it("stale: Old data with the capture time, grey numbers, level words kept, hint", () => {
		const { container } = renderMonitor({
			snapshot: sampleSnapshot("claudeStale", "codexStaleLow"),
		});
		const claude = card(container, "Claude Code");
		expect(claude.classList).toContain("is-stale");
		expect(text(claude.querySelector(".card-head") as Element)).toBe(
			"Claude Code Old data Captured 3 h ago",
		);
		expect(text(claude.querySelector(".hint") as Element)).toBe(
			"Updates when Claude Code replies.",
		);
		const codex = card(container, "Codex");
		expect(text(rows(codex)[0] as HTMLElement)).toBe(
			"5-hour limit Low remaining 81% used 19% left Resets in 1h 25m",
		);
		expect(rows(codex)[0]?.classList).toContain("is-stale");
		// Bars keep their fill.
		expect(fills(codex)[0]).toBe("81%");
	});

	it("reset: 0% used, an empty bar, a Reset pill, the time it reset", () => {
		const { container } = renderMonitor({
			snapshot: sampleSnapshot("claudeOk", "codexReset"),
		});
		const codex = card(container, "Codex");
		expect(rows(codex).map(text)).toEqual([
			"5-hour limit Reset 0% used 100% left Reset at 12:40",
			"Weekly limit 53% used 47% left Resets Sat 21:12",
		]);
		expect(codex.querySelector(".badge")?.classList).toContain("badge-reset");
		expect(fills(codex)).toEqual([null, "53%"]);
		expect(text(codex.querySelector(".hint") as Element)).toBe(
			"New numbers come with the next reply.",
		);
	});

	it("one limit missing: No data, an outlined bar, no fill and nothing left or reset", () => {
		const { container } = renderMonitor({
			snapshot: sampleSnapshot("claudeOk", "codexHalf"),
		});
		const codex = card(container, "Codex");
		expect(rows(codex).map(text)).toEqual([
			"5-hour limit 40% used 60% left Resets in 2h 55m",
			"Weekly limit No data",
		]);
		const weekly = rows(codex)[1] as HTMLElement;
		expect(weekly.classList).toContain("st-unavailable");
		expect(weekly.querySelector(".bar")?.classList).toContain("bar-none");
		expect(fills(codex)[1]).toBeNull();
	});

	it("shows a known value with an unknown reset time, without a tooltip", () => {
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
		const row = rows(card(container, "Claude Code"))[0] as HTMLElement;
		expect(text(row)).toBe("5-hour limit 9% used 91% left Reset time unknown");
		expect(row.querySelector("[role=tooltip]")).toBeNull();
	});

	it.each([
		[
			"claude",
			"no-source",
			"Claude Code limits not set up",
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
		"unavailable %s %s: says why, no rows, keeps Details",
		(tool, reason, title, body) => {
			const snapshot =
				tool === "claude"
					? sampleSnapshot(reason, "codexLow")
					: sampleSnapshot("claudeOk", reason);
			const { container } = renderMonitor({ snapshot });
			const el = card(container, tool === "claude" ? "Claude Code" : "Codex");
			expect(el.querySelector(".empty b")?.textContent).toBe(title);
			expect(text(el.querySelector(".empty p") as Element)).toBe(body);
			expect(rows(el)).toHaveLength(0);
			expect(el.querySelector(".age")).toBeNull();
			expect(el.querySelector("[data-open]")).not.toBeNull();
		},
	);
});

describe("glance view, as time passes", () => {
	it("updates relative times from now", () => {
		const { container, rerenderWith } = renderMonitor();
		rerenderWith({ now: SAMPLE_NOW + 30 * 60 });
		const claude = card(container, "Claude Code");
		expect(text(rows(claude)[0] as HTMLElement)).toBe(
			"5-hour limit 9% used 91% left Resets in 1h 44m",
		);
		expect(text(claude.querySelector(".age") as Element)).toBe(
			"Captured 32 min ago",
		);
	});

	it("turns a window into reset when its time passes, without new data", () => {
		const { container, rerenderWith } = renderMonitor({
			snapshot: sampleSnapshot("claudeOk", "codexOut"),
		});
		rerenderWith({ now: at(1, 14, 3) });
		const codex = card(container, "Codex");
		expect(text(rows(codex)[0] as HTMLElement)).toBe(
			"5-hour limit Reset 0% used 100% left Reset at 14:03",
		);
	});

	it("turns the data stale after an hour, without new data", () => {
		const { container, rerenderWith } = renderMonitor();
		rerenderWith({ now: at(1, 14, 14) });
		const claude = card(container, "Claude Code");
		expect(claude.querySelector(".chip-old")).not.toBeNull();
		expect(text(claude.querySelector(".age") as Element)).toBe(
			"Captured 1 h ago",
		);
	});
});
