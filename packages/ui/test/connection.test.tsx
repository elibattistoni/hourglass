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
		expect(screen.getByRole("status").textContent).toBe("Connecting…");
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
		expect(container.querySelector(".banner")?.getAttribute("role")).toBe(
			"status",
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

	it("counts down to the next attempt each second; only the state word is announced", () => {
		vi.setSystemTime(1_000_000);
		const { container } = renderMonitor({ connection: lost(1_008_000) });
		const conn = container.querySelector(".conn") as HTMLElement;
		expect(text(conn)).toBe("Reconnecting in 8 s · Retry now");
		expect(conn.querySelector("[role=status]")?.textContent).toBe(
			"Reconnecting",
		);
		act(() => {
			vi.advanceTimersByTime(3000);
		});
		expect(text(conn)).toBe("Reconnecting in 5 s · Retry now");
		act(() => {
			vi.advanceTimersByTime(5000);
		});
		expect(text(conn)).toBe("Reconnecting… · Retry now");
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
