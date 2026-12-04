import { SAMPLE_NOW } from "@ai-usage-monitor/ui/samples";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ATTEMPT_MS, DemoApp, demoTime } from "../src/demo/DemoApp";
import { SLOW_AFTER_MS } from "../src/stream";
import { FakeSource } from "./fakes";

beforeEach(() => {
	FakeSource.created = [];
	vi.stubGlobal("EventSource", FakeSource);
	// `performance` too: the demo clock runs on performance.now().
	vi.useFakeTimers({
		toFake: ["setTimeout", "setInterval", "Date", "performance"],
	});
	vi.setSystemTime(SAMPLE_NOW * 1000);
	history.replaceState(null, "", "/");
	document.title = "";
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

const advance = (ms: number) =>
	act(() => {
		vi.advanceTimersByTime(ms);
	});

/** Codex's 5-hour row: percentage used and level word. */
function codexFiveHour(c: HTMLElement) {
	const card = [...c.querySelectorAll<HTMLElement>(".card")].find(
		(el) => el.querySelector("h2")?.textContent === "Codex",
	);
	const row = card?.querySelector(".lrow");
	return {
		used: row?.querySelector(".num")?.textContent,
		badge: row?.querySelector(".badge")?.textContent ?? null,
	};
}

const pick = (label: string) =>
	fireEvent.change(screen.getByLabelText("Scenario"), {
		target: {
			value: [
				...screen.getByLabelText<HTMLSelectElement>("Scenario").options,
			].find((o) => o.text === label)?.value,
		},
	});

describe("DemoApp theme", () => {
	beforeEach(() => {
		localStorage.clear();
		delete document.documentElement.dataset.theme;
	});

	it("opens in dark when nothing is saved, with the System / Light / Dark switch", () => {
		render(<DemoApp />);
		expect(document.documentElement.dataset.theme).toBe("dark");
		for (const name of ["System", "Light", "Dark"]) {
			expect(screen.getByRole("button", { name })).toBeTruthy();
		}
		expect(
			screen.getByRole("button", { name: "Dark" }).getAttribute("aria-pressed"),
		).toBe("true");
	});

	it("remembers System, so a reload doesn't go back to dark", () => {
		const { unmount } = render(<DemoApp />);
		fireEvent.click(screen.getByRole("button", { name: "System" }));
		expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
		expect(localStorage.getItem("ai-usage-monitor:demo-theme")).toBe("system");
		// Not the local app's key.
		expect(localStorage.getItem("ai-usage-monitor:theme")).toBeNull();
		unmount();

		render(<DemoApp />);
		expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
		expect(
			screen
				.getByRole("button", { name: "System" })
				.getAttribute("aria-pressed"),
		).toBe("true");
	});
});

describe("DemoApp", () => {
	it("says it's a demo with fake data, shows the demo time, and connects nowhere", () => {
		render(<DemoApp />);
		const bar = screen.getByRole("complementary", { name: "Demo" });
		expect(bar.textContent).toContain("Fake data, not anyone’s real usage.");
		// Back to the product page, at the site's root.
		expect(
			screen
				.getByRole("link", { name: "About Hourglass" })
				.getAttribute("href"),
		).toBe("/");
		expect(bar.textContent).toContain("120× speed");
		// The demo clock's time: 2 demo minutes pass each real second.
		const time = () => bar.querySelector(".demo-time b")?.textContent;
		expect(time()).toBe(demoTime(SAMPLE_NOW));
		advance(30_000);
		expect(time()).toBe(demoTime(SAMPLE_NOW + 60 * 60));
		expect(screen.getByLabelText<HTMLSelectElement>("Scenario").value).toBe(
			"typical",
		);
		expect(document.title).toMatch(/ \(demo\)$/);
		// No local files to read again.
		expect(
			screen.queryByRole("button", { name: "Re-read local data" }),
		).toBeNull();
		advance(60_000);
		expect(FakeSource.created).toHaveLength(0);
	});

	it("doesn't go back when the system clock is set back", () => {
		const { container } = render(<DemoApp />);
		advance(10_000);
		const before = codexFiveHour(container).used;
		vi.setSystemTime(Date.now() - 60_000);
		advance(1000);
		const after = codexFiveHour(container).used;
		expect(Number.parseInt(after ?? "", 10)).toBeGreaterThanOrEqual(
			Number.parseInt(before ?? "", 10),
		);
	});

	it("fills Codex's 5-hour limit until it runs out, then resets", () => {
		const { container } = render(<DemoApp />);
		const start = codexFiveHour(container);
		expect(start.badge).toBeNull();
		const seen = new Set<string | null>();
		for (let s = 0; s < 90; s += 1) {
			advance(1000);
			seen.add(codexFiveHour(container).badge);
		}
		expect(seen).toContain("Low remaining");
		expect(seen).toContain("Almost out");
		expect(seen).toContain("Limit reached");
		expect(seen).toContain("Reset");
	});

	it("Pause stops the demo clock and Play goes on from there", () => {
		const { container } = render(<DemoApp />);
		advance(5000);
		fireEvent.click(screen.getByRole("button", { name: "Pause" }));
		const paused = codexFiveHour(container).used;
		advance(30_000);
		expect(codexFiveHour(container).used).toBe(paused);
		fireEvent.click(screen.getByRole("button", { name: "Play" }));
		advance(20_000);
		expect(codexFiveHour(container).used).not.toBe(paused);
	});

	it("shows tokens for several models, and says the numbers are made up, in the detail views", () => {
		history.replaceState(null, "", "/#claude");
		const { container, unmount } = render(<DemoApp />);
		// Three models and the total.
		expect(container.querySelectorAll(".tok tbody tr")).toHaveLength(4);
		const source = container.querySelector(".from")?.textContent;
		expect(source).toContain("Made up by this demo");
		expect(source).not.toMatch(/^From/);
		unmount();
		history.replaceState(null, "", "/#codex");
		const codex = render(<DemoApp />);
		expect(codex.container.querySelectorAll(".tok tbody tr")).toHaveLength(3);
	});

	it("each scenario applies to both tools, without the clock controls", () => {
		const { container } = render(<DemoApp />);
		const badges = (tool: string) =>
			[
				...([...container.querySelectorAll<HTMLElement>(".card")]
					.find((el) => el.querySelector("h2")?.textContent === tool)
					?.querySelectorAll(".badge") ?? []),
			].map((b) => b.textContent);
		pick("Running low");
		expect(badges("Claude Code")).toEqual(["Low remaining"]);
		expect(badges("Codex")).toEqual(["Almost out"]);
		pick("Limit reached");
		expect(badges("Claude Code")).toEqual(["Limit reached"]);
		expect(badges("Codex")).toEqual(["Limit reached"]);
		pick("Old data");
		expect(container.querySelectorAll(".chip-old")).toHaveLength(2);
		expect(screen.queryByRole("button", { name: "Pause" })).toBeNull();
		expect(screen.getByRole("complementary").textContent).not.toContain(
			"speed",
		);
		pick("Tool not set up");
		expect(container.textContent).toContain("Claude Code limits not set up");
		expect(container.textContent).toContain("No Codex data on this computer");
	});

	it("Connection lost keeps failing to reconnect, with a countdown", () => {
		const { container } = render(<DemoApp />);
		pick("Connection lost");
		const status = () => container.querySelector(".conn")?.textContent;
		const banner = () => container.querySelector(".banner")?.textContent;
		expect(banner()).toContain("Lost connection");
		const lastUpdate = banner();
		expect(status()).toBe("Reconnecting… · Retry now");
		advance(ATTEMPT_MS);
		expect(status()).toBe("Reconnecting in 1 s · Retry now");
		advance(1000);
		expect(status()).toBe("Reconnecting… · Retry now");
		advance(ATTEMPT_MS);
		expect(status()).toBe("Reconnecting in 2 s · Retry now");
		fireEvent.click(screen.getByRole("button", { name: "Retry now" }));
		expect(status()).toBe("Reconnecting… · Retry now");
		// Failing attempts don't move the last update.
		advance(60_000);
		expect(banner()).toBe(lastUpdate);
		pick("Typical day");
		expect(status()).toBe("Connected");
	});

	it("Connection lost shows readings captured before the last update, for both tools", () => {
		const hhmm = (s: string | null | undefined) => s?.match(/\d\d:\d\d/)?.[0];
		for (const tool of ["claude", "codex"]) {
			history.replaceState(null, "", `/#${tool}`);
			const { container, unmount } = render(<DemoApp />);
			pick("Connection lost");
			const lastUpdate = hhmm(container.querySelector(".banner")?.textContent);
			const captured = hhmm(
				[...container.querySelectorAll("dt")].find(
					(dt) => dt.textContent === "Captured",
				)?.nextElementSibling?.textContent,
			);
			expect(lastUpdate).toBeDefined();
			expect(captured).toBeDefined();
			// Same day, so "HH:MM" strings compare in time order.
			expect((captured as string) < (lastUpdate as string)).toBe(true);
			unmount();
		}
	});

	describe("at local midnight", () => {
		const midnight = () => {
			const m = new Date(SAMPLE_NOW * 1000);
			m.setHours(24, 0, 0, 0);
			return m.getTime();
		};
		const total = (c: HTMLElement) =>
			c.querySelector(".tok tbody tr:last-child")?.textContent;
		const openAt = (ms: number, label: string) => {
			vi.setSystemTime(ms);
			history.replaceState(null, "", "/#claude");
			const { container } = render(<DemoApp />);
			pick(label);
			return container;
		};

		it("a connected scenario starts today's tokens again", () => {
			const c = openAt(midnight() - 60_000, "Running low");
			const before = total(c);
			advance(60_000);
			expect(total(c)).not.toBe(before);
		});

		it("Connection lost stays as it was", () => {
			const c = openAt(midnight() - 60_000, "Connection lost");
			const hhmm = () =>
				c.querySelector(".banner")?.textContent?.match(/\d\d:\d\d/)?.[0];
			const before = { tokens: total(c), lastUpdate: hhmm() };
			advance(120_000);
			act(() => {
				window.dispatchEvent(new Event("focus"));
			});
			expect({ tokens: total(c), lastUpdate: hhmm() }).toEqual(before);
		});

		it("catches up after the computer slept through it", () => {
			// Timers don't run during sleep: only the wall clock moves.
			const c = openAt(midnight() - 4 * 3600_000, "Running low");
			const before = total(c);
			vi.setSystemTime(midnight() + 8 * 3600_000);
			act(() => {
				document.dispatchEvent(new Event("visibilitychange"));
			});
			expect(total(c)).not.toBe(before);
		});

		it("catches up within a minute of waking, without any event", () => {
			const c = openAt(midnight() - 4 * 3600_000, "Running low");
			const before = total(c);
			vi.setSystemTime(midnight() + 8 * 3600_000);
			advance(60_000);
			expect(total(c)).not.toBe(before);
		});
	});

	it("marks the acted-out connection messages as simulated, in both views", () => {
		for (const view of ["", "#claude"]) {
			history.replaceState(null, "", `/${view}`);
			const { container, unmount } = render(<DemoApp />);
			pick("Connecting");
			advance(SLOW_AFTER_MS);
			expect(container.querySelector(".slow-hint")?.textContent).toMatch(
				/^Simulated: Still connecting/,
			);
			expect(screen.getByRole("status").textContent).toMatch(/^Simulated: /);
			pick("Connection lost");
			expect(container.querySelector(".banner")?.textContent).toMatch(
				/^Simulated: Lost connection/,
			);
			expect(screen.getByRole("status").textContent).toMatch(
				/^Simulated: Lost connection/,
			);
			unmount();
		}
	});

	it("Connecting shows placeholders, then the hint to start the server", () => {
		const { container } = render(<DemoApp />);
		pick("Connecting");
		expect(container.querySelectorAll(".skel-row")).toHaveLength(4);
		expect(container.querySelector(".slow-hint")).toBeNull();
		advance(SLOW_AFTER_MS);
		expect(container.querySelector(".slow-hint")).not.toBeNull();
	});

	it("Typical day starts its story again when picked again", () => {
		const { container } = render(<DemoApp />);
		const start = codexFiveHour(container).used;
		advance(20_000);
		expect(codexFiveHour(container).used).not.toBe(start);
		pick("Old data");
		pick("Typical day");
		expect(codexFiveHour(container).used).toBe(start);
	});
});
