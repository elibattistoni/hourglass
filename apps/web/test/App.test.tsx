import { SAMPLE_NOW } from "@ai-usage-monitor/ui/samples";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DemoApp, LiveApp, TICK_MS, viewFromHash } from "../src/App";
import { FakeSource, usageMessage } from "./fakes";

function setHash(hash: string) {
	history.replaceState(null, "", hash === "" ? "/" : `/${hash}`);
}

beforeEach(() => {
	FakeSource.created = [];
	vi.stubGlobal("EventSource", FakeSource);
	vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "Date"] });
	vi.setSystemTime(SAMPLE_NOW * 1000);
	setHash("");
	document.title = "";
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

/** Sends a message on the app's current EventSource. */
function send(...args: Parameters<typeof usageMessage>) {
	act(() => FakeSource.latest().send(usageMessage(...args)));
}

const card = (c: HTMLElement, name: string) =>
	[...c.querySelectorAll<HTMLElement>(".card")].find(
		(el) => el.querySelector("h2")?.textContent === name,
	) as HTMLElement;

const cardNames = (c: HTMLElement) =>
	[...c.querySelectorAll(".card h2")].map((h) => h.textContent);

describe("viewFromHash", () => {
	it.each([
		["", "glance"],
		["#", "glance"],
		["#claude", "claude"],
		["#codex", "codex"],
		["#other", "glance"],
		["#claude/x", "glance"],
	])("%j → %s", (hash, view) => {
		expect(viewFromHash(hash)).toBe(view);
	});
});

describe("LiveApp", () => {
	it("connects to /api/events and shows placeholders until the first message", () => {
		const { container } = render(<LiveApp />);
		expect(FakeSource.latest().url).toBe("/api/events");
		expect(container.querySelector(".conn")?.textContent).toBe("Connecting…");
		expect(container.querySelectorAll(".skel-row")).toHaveLength(4);
		expect(document.title).toBe("Usage limits");
	});

	it("shows the data and leads the tab title with a low limit", () => {
		const { container } = render(<LiveApp />);
		send();
		expect(screen.getByRole("status").textContent).toBe("Connected.");
		expect(cardNames(container)).toEqual(["Claude Code", "Codex"]);
		expect(document.title).toBe("Codex 5h low remaining · Usage limits");
	});

	it("updates relative times every 30 s", () => {
		const { container } = render(<LiveApp />);
		send();
		const age = () => container.querySelector(".age .tip-target")?.textContent;
		expect(age()).toBe("Captured 2 min ago");
		act(() => {
			vi.advanceTimersByTime(TICK_MS);
		});
		expect(age()).toBe("Captured 2 min ago");
		act(() => {
			vi.advanceTimersByTime(TICK_MS);
		});
		expect(age()).toBe("Captured 3 min ago");
	});

	it("shows the banner when the connection drops after data", () => {
		const { container } = render(<LiveApp />);
		send();
		act(() => FakeSource.latest().fail(true));
		expect(container.querySelector(".banner")?.textContent).toContain(
			"Lost connection",
		);
		act(() => {
			vi.advanceTimersByTime(1000);
		});
		expect(FakeSource.created).toHaveLength(2);
		send();
		expect(container.querySelector(".banner")).toBeNull();
	});

	it("opens a detail view from Details and names it in the hash", () => {
		render(<LiveApp />);
		send();
		fireEvent.click(screen.getByRole("button", { name: "Details, Codex" }));
		// jsdom fires hashchange for the new hash.
		act(() => {
			dispatchEvent(new HashChangeEvent("hashchange"));
		});
		expect(location.hash).toBe("#codex");
		expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
			"Codex usage",
		);
	});

	it("opens the detail view named in the hash on load, and Back clears it", () => {
		setHash("#claude");
		render(<LiveApp />);
		send();
		expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
			"Claude Code usage",
		);
		fireEvent.click(screen.getByRole("button", { name: "Back" }));
		expect(location.hash).toBe("");
		expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
			"Usage limits",
		);
	});

	it("shows the tokens by model a message carries, and says so when it has none", () => {
		setHash("#claude");
		const { container } = render(<LiveApp />);
		const message = JSON.parse(usageMessage());
		const counts = (input: number, output: number) => ({
			input,
			output,
			cacheWrite: 0,
			cacheRead: 1e6,
		});
		message.tools.claude.tokens = [
			{
				model: "claude-opus-5-5",
				today: counts(100, 1100),
				week: counts(2000, 3000),
			},
		];
		act(() => FakeSource.latest().send(JSON.stringify(message)));
		const rows = [...container.querySelectorAll(".tok tbody tr")].map((tr) =>
			[...tr.querySelectorAll("th, td")].map((cell) => cell.textContent),
		);
		// Compact number, then the exact one in its tooltip; cache reads not counted.
		expect(rows[0]).toEqual(["claude-opus-5-5", "1.2k1,200", "5k5,000"]);

		message.tools.claude.tokens = null;
		act(() => FakeSource.latest().send(JSON.stringify(message)));
		expect(container.querySelector(".tok")).toBeNull();
		expect(screen.getByText("Token counts couldn’t be read.")).toBeTruthy();
	});

	it("follows the browser's back and forward through the hash", () => {
		render(<LiveApp />);
		send();
		act(() => {
			setHash("#codex");
			dispatchEvent(new HashChangeEvent("hashchange"));
		});
		expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
			"Codex usage",
		);
		act(() => {
			setHash("");
			dispatchEvent(new HashChangeEvent("hashchange"));
		});
		expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
			"Usage limits",
		);
	});

	describe("browser history (Codex review, PR #8)", () => {
		/** Runs a navigation, then lets jsdom's history traversal finish. */
		async function nav(step: () => void) {
			await act(async () => {
				step();
				await new Promise((resolve) => setTimeout(resolve, 20));
			});
		}
		const title = () => screen.getByRole("heading", { level: 1 }).textContent;
		const backButton = () => screen.getByRole("button", { name: "Back" });

		beforeEach(() => {
			// jsdom traverses history on real timers.
			vi.useRealTimers();
		});

		it("keeps the detail entry through Back, Forward and Back again", async () => {
			render(<LiveApp />);
			send();
			await nav(() =>
				fireEvent.click(screen.getByRole("button", { name: "Details, Codex" })),
			);
			expect(location.hash).toBe("#codex");
			await nav(() => fireEvent.click(backButton()));
			expect(title()).toBe("Usage limits");
			await nav(() => history.forward());
			expect(title()).toBe("Codex usage");
			await nav(() => fireEvent.click(backButton()));
			expect(title()).toBe("Usage limits");
			// The Codex entry is still there for the browser's Forward.
			await nav(() => history.forward());
			expect(location.hash).toBe("#codex");
			expect(title()).toBe("Codex usage");
		});

		it("goes to the cards, not an earlier detail view, after the hash changed", async () => {
			render(<LiveApp />);
			send();
			await nav(() =>
				fireEvent.click(screen.getByRole("button", { name: "Details, Codex" })),
			);
			await nav(() => {
				location.hash = "claude";
			});
			expect(title()).toBe("Claude Code usage");
			await nav(() => fireEvent.click(backButton()));
			expect(title()).toBe("Usage limits");
			expect(location.hash).toBe("");
		});

		it("adds an entry when Back starts from a detail view opened by URL", async () => {
			setHash("#claude");
			render(<LiveApp />);
			send();
			await nav(() => fireEvent.click(backButton()));
			expect(title()).toBe("Usage limits");
			// The browser's Back still returns to the detail view.
			await nav(() => history.back());
			expect(title()).toBe("Claude Code usage");
		});
	});

	it("Refresh opens a new connection for fresh numbers", () => {
		const { container } = render(<LiveApp />);
		send();
		const first = FakeSource.latest();
		fireEvent.click(screen.getByRole("button", { name: "Re-read local data" }));
		expect(first.closed).toBe(true);
		expect(FakeSource.created).toHaveLength(2);
		send("claudeStale", "codexLow");
		expect(
			card(container, "Claude Code").querySelector(".chip-old"),
		).not.toBeNull();
	});

	it("closes the connection when unmounted", () => {
		const { unmount } = render(<LiveApp />);
		const source = FakeSource.latest();
		unmount();
		expect(source.closed).toBe(true);
	});
});

describe("theme switch", () => {
	beforeEach(() => {
		localStorage.clear();
		delete document.documentElement.dataset.theme;
	});

	it("applies the choice to the page and remembers it", () => {
		const { unmount } = render(<LiveApp />);
		expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
		fireEvent.click(screen.getByRole("button", { name: "Dark" }));
		expect(document.documentElement.dataset.theme).toBe("dark");
		expect(localStorage.getItem("ai-usage-monitor:theme")).toBe("dark");
		unmount();
		delete document.documentElement.dataset.theme;

		render(<LiveApp />);
		expect(document.documentElement.dataset.theme).toBe("dark");
		expect(
			screen.getByRole("button", { name: "Dark" }).getAttribute("aria-pressed"),
		).toBe("true");
	});

	it("follows the system again after System", () => {
		localStorage.setItem("ai-usage-monitor:theme", "light");
		render(<LiveApp />);
		expect(document.documentElement.dataset.theme).toBe("light");
		fireEvent.click(screen.getByRole("button", { name: "System" }));
		expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
		expect(localStorage.getItem("ai-usage-monitor:theme")).toBeNull();
	});
});

describe("DemoApp", () => {
	it("shows fake data without connecting, with tokens in Claude's detail view", () => {
		setHash("#claude");
		const { container } = render(<DemoApp />);
		expect(FakeSource.created).toHaveLength(0);
		expect(screen.getByRole("status").textContent).toBe("Connected.");
		expect(container.querySelectorAll(".tok tbody tr")).toHaveLength(4);
		expect(container.querySelectorAll(".lim")).toHaveLength(2);
	});

	it("Refresh makes the fake data again for the current time", () => {
		const { container } = render(<DemoApp />);
		const reset = () =>
			container.querySelector(".lrow .wr .tip-target")?.textContent;
		expect(reset()).toBe("Resets in 2h 14m");
		act(() => {
			vi.advanceTimersByTime(10 * 60_000);
		});
		expect(reset()).toBe("Resets in 2h 4m");
		fireEvent.click(screen.getByRole("button", { name: "Re-read local data" }));
		expect(reset()).toBe("Resets in 2h 14m");
		expect(FakeSource.created).toHaveLength(0);
	});

	it("shows both cards with current-looking reset times", () => {
		const { container } = render(<DemoApp />);
		expect(cardNames(container)).toEqual(["Claude Code", "Codex"]);
		const resets = [...container.querySelectorAll(".lrow .wr .tip-target")].map(
			(el) => el.textContent,
		);
		expect(resets).toEqual([
			"Resets in 2h 14m",
			"Resets Wed 16:15",
			"Resets in 1h 25m",
			"Resets Sat 21:15",
		]);
		expect(document.title).toBe("Codex 5h low remaining · Usage limits");
	});
});
