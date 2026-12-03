import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Connection } from "../src/connection";
import { at, SAMPLE_NOW, sampleSnapshot } from "../src/samples";
import { tabTitle, toolsAt } from "../src/UsageMonitor";
import { card, renderMonitor, text } from "./helpers";

const lost = (retryAt: number | null): Connection => ({
	state: "disconnected",
	lastMessageAt: at(1, 13, 14),
	retryAt,
});

describe("connecting", () => {
	it("shows placeholders in the shape of the cards, then the slow hint", () => {
		const { container, rerenderWith } = renderMonitor({
			snapshot: null,
			connection: { state: "connecting", slow: false },
		});
		expect(text(container.querySelector(".conn") as Element)).toBe(
			"Connecting…",
		);
		// Nothing to announce while a normal connection is under way.
		expect(screen.getByRole("status").textContent).toBe("");
		const cards = [...container.querySelectorAll(".card")];
		expect(cards.map((c) => c.querySelector("h2")?.textContent)).toEqual([
			"Claude Code",
			"Codex",
		]);
		expect(cards.every((c) => c.getAttribute("aria-hidden") === "true")).toBe(
			true,
		);
		// Two placeholder rows per card, in the shape of the limit rows.
		expect(container.querySelectorAll(".skel-row")).toHaveLength(4);
		expect(container.querySelector(".slow-hint")).toBeNull();

		rerenderWith({ connection: { state: "connecting", slow: true } });
		expect(text(container.querySelector(".slow-hint") as Element)).toBe(
			"Still connecting. Is the server running? pnpm --filter @ai-usage-monitor/server start",
		);
		expect(screen.getByRole("status").textContent).toBe(
			"Still connecting. Is the server running?",
		);
	});
});

describe("disconnected", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it("keeps the numbers at full contrast under a banner, in the glance view", () => {
		vi.setSystemTime(1_000_000);
		const { container } = renderMonitor({ connection: lost(1_008_000) });
		expect(text(container.querySelector(".banner") as Element)).toBe(
			"Lost connection to the local server. Last local update: 13:14.",
		);
		// The banner is plain text; the announcement comes from the one live
		// region, which was there before the connection dropped.
		expect(container.querySelector(".banner")?.hasAttribute("role")).toBe(
			false,
		);
		expect(screen.getByRole("status").textContent).toBe(
			"Lost connection to the local server. Showing the last numbers.",
		);
		expect(container.querySelector(".app")?.classList).toContain("dimmed");
		expect(
			text(card(container, "Claude Code").querySelector(".lrow") as Element),
		).toBe("5-hour limit 9% used 91% left Resets in 2h 14m");
	});

	it("keeps the banner in the detail view", () => {
		vi.setSystemTime(1_000_000);
		const { container } = renderMonitor({
			view: "claude",
			connection: lost(1_008_000),
		});
		expect(text(container.querySelector(".banner") as Element)).toBe(
			"Lost connection to the local server. Last local update: 13:14.",
		);
	});

	it("names the day when the numbers are from another day", () => {
		vi.setSystemTime(1_000_000);
		const { container } = renderMonitor({
			connection: lost(null),
			now: at(2, 9, 0),
		});
		expect(text(container.querySelector(".banner") as Element)).toBe(
			"Lost connection to the local server. Last local update: Tue 1 Dec, 13:14.",
		);
	});

	it("counts down to the next attempt each second, outside the live region", () => {
		vi.setSystemTime(1_000_000);
		const { container } = renderMonitor({ connection: lost(1_008_000) });
		const conn = container.querySelector(".conn") as HTMLElement;
		expect(text(conn)).toBe("Reconnecting in 8 s · Retry now");
		expect(conn.querySelector("[role=status]")).toBeNull();
		const region = screen.getByRole("status");
		const before = region.textContent;
		act(() => {
			vi.advanceTimersByTime(3000);
		});
		expect(text(conn)).toBe("Reconnecting in 5 s · Retry now");
		act(() => {
			vi.advanceTimersByTime(5000);
		});
		expect(text(conn)).toBe("Reconnecting… · Retry now");
		// The live region didn't change with the countdown.
		expect(screen.getByRole("status")).toBe(region);
		expect(region.textContent).toBe(before);
	});

	it("says Reconnecting… while an attempt runs, and retries on request", () => {
		const onRetry = vi.fn();
		const { container } = renderMonitor({ connection: lost(null), onRetry });
		expect(text(container.querySelector(".conn") as Element)).toBe(
			"Reconnecting… · Retry now",
		);
		fireEvent.click(screen.getByRole("button", { name: "Retry now" }));
		expect(onRetry).toHaveBeenCalledTimes(1);
	});
});

describe("connection announcements", () => {
	it("use one live region that stays across states and views", () => {
		const { rerenderWith } = renderMonitor({
			snapshot: null,
			connection: { state: "connecting", slow: false },
		});
		const region = screen.getByRole("status");
		expect(region.textContent).toBe("");
		rerenderWith({ connection: { state: "live" } });
		expect(screen.getByRole("status")).toBe(region);
		expect(region.textContent).toBe("Connected.");
		rerenderWith({ connection: lost(null), view: "codex" });
		expect(screen.getByRole("status")).toBe(region);
		expect(region.textContent).toBe(
			"Lost connection to the local server. Showing the last numbers.",
		);
		expect(screen.getAllByRole("status")).toHaveLength(1);
	});

	it("show the start command in the detail view too", () => {
		const { container } = renderMonitor({
			view: "claude",
			snapshot: null,
			connection: { state: "connecting", slow: true },
		});
		expect(text(container.querySelector(".slow-hint") as Element)).toBe(
			"Still connecting. Is the server running? pnpm --filter @ai-usage-monitor/server start",
		);
	});

	it("say they are simulated when the demo acts them out, in every view", () => {
		const { container, rerenderWith } = renderMonitor({
			snapshot: null,
			connection: { state: "connecting", slow: true },
			simulated: true,
		});
		expect(text(container.querySelector(".slow-hint") as Element)).toBe(
			"Simulated: Still connecting. Is the server running? pnpm --filter @ai-usage-monitor/server start",
		);
		expect(screen.getByRole("status").textContent).toBe(
			"Simulated: Still connecting. Is the server running?",
		);
		const disconnected = {
			snapshot: sampleSnapshot(),
			connection: lost(null),
		};
		rerenderWith(disconnected);
		expect(text(container.querySelector(".banner") as Element)).toBe(
			"Simulated: Lost connection to the local server. Last local update: 13:14.",
		);
		expect(screen.getByRole("status").textContent).toBe(
			"Simulated: Lost connection to the local server. Showing the last numbers.",
		);
		rerenderWith({ ...disconnected, view: "claude" });
		expect(text(container.querySelector(".banner") as Element)).toBe(
			"Simulated: Lost connection to the local server. Last local update: 13:14.",
		);
		// Nothing to announce stays silent, without a lone prefix.
		rerenderWith({ connection: { state: "connecting", slow: false } });
		expect(screen.getByRole("status").textContent).toBe("");
	});
});

describe("tabTitle", () => {
	it("is the app name when nothing needs attention or there is no data", () => {
		expect(tabTitle(null)).toBe("Usage limits");
		expect(
			tabTitle(toolsAt(sampleSnapshot("claudeOk", "no-source"), SAMPLE_NOW)),
		).toBe("Usage limits");
	});

	it("leads with every limit that needs attention", () => {
		expect(tabTitle(toolsAt(sampleSnapshot(), SAMPLE_NOW))).toBe(
			"Codex 5h low remaining · Usage limits",
		);
		expect(
			tabTitle(toolsAt(sampleSnapshot("claudeOk", "codexOut"), SAMPLE_NOW)),
		).toBe("Codex 5h limit reached · Codex week almost out · Usage limits");
	});

	it("drops a limit once it has reset", () => {
		expect(
			tabTitle(toolsAt(sampleSnapshot("claudeOk", "codexOut"), at(1, 14, 3))),
		).toBe("Codex week almost out · Usage limits");
	});
});
