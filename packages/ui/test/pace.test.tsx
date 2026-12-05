import { describe, expect, it } from "vitest";
import { sampleSnapshot } from "../src/samples";
import { card, renderMonitor, text } from "./helpers";

describe("pace mark", () => {
	/** Each row's mark position, or null without a mark. */
	const marks = (cardEl: HTMLElement) =>
		[...cardEl.querySelectorAll<HTMLElement>(".lrow")].map(
			(r) => r.querySelector<HTMLElement>(".bar > .pace")?.style.left ?? null,
		);
	const near = (left: string | null) =>
		left === null ? null : Math.round(Number.parseFloat(left) * 10) / 10;

	it("sits at the share of the window's time that has passed", () => {
		const { container } = renderMonitor();
		// 2h 14m of 5 hours left; 26h 45m of a week left.
		expect(marks(card(container, "Claude Code")).map(near)).toEqual([
			55.3, 84.1,
		]);
	});

	it("is inside the decorative bar, and read out as text", () => {
		const { container } = renderMonitor();
		const row = card(container, "Claude Code").querySelector(
			".lrow",
		) as HTMLElement;
		expect(row.querySelector(".pace")?.closest("[aria-hidden]")).not.toBeNull();
		expect(row.querySelector(".lrow-meta .sr-only")?.textContent).toBe(
			", 55% of the window’s time has passed",
		);
	});

	it("is left out without data, after a reset and without a reset time", () => {
		const { container } = renderMonitor({
			snapshot: sampleSnapshot("claudeNoReset", "codexReset"),
		});
		expect(marks(card(container, "Claude Code"))).toEqual([null, null]);
		const [fiveHour, weekly] = marks(card(container, "Codex"));
		expect(fiveHour).toBeNull();
		expect(weekly).not.toBeNull();
		const half = renderMonitor({
			snapshot: sampleSnapshot("claudeOk", "codexHalf"),
		});
		expect(marks(card(half.container, "Codex"))[1]).toBeNull();
	});

	it("is explained once under the cards when any bar has one", () => {
		const { container, rerenderWith } = renderMonitor();
		expect(container.querySelectorAll(".pace-note")).toHaveLength(1);
		expect(text(container.querySelector(".pace-note") as Element)).toBe(
			"The mark shows how much of the window’s time has passed. A bar past its mark is using the limit faster than time is passing.",
		);
		rerenderWith({ snapshot: sampleSnapshot("claudeNoReset", "no-source") });
		expect(container.querySelector(".pace-note")).toBeNull();
	});

	it("is explained in the detail view too", () => {
		const { container, rerenderWith } = renderMonitor({ view: "claude" });
		expect(container.querySelector(".detail .pace-note")).not.toBeNull();
		rerenderWith({ snapshot: sampleSnapshot("claudeNoReset", "codexLow") });
		expect(container.querySelector(".pace-note")).toBeNull();
	});
});
