import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderMonitor } from "./helpers";

const pressed = () =>
	within(screen.getByRole("group", { name: "Theme" }))
		.getAllByRole("button")
		.map(
			(b) =>
				`${b.getAttribute("aria-label")}:${b.getAttribute("aria-pressed")}`,
		);

describe("theme switch", () => {
	it("sits in the glance header and marks the current choice", () => {
		const { container } = renderMonitor({
			theme: "dark",
			onThemeChange: () => {},
		});
		expect(container.querySelector(".apphead .seg")).not.toBeNull();
		expect(pressed()).toEqual(["System:false", "Light:false", "Dark:true"]);
	});

	it("starts on System", () => {
		renderMonitor({ onThemeChange: () => {} });
		expect(pressed()).toEqual(["System:true", "Light:false", "Dark:false"]);
	});

	it("reports a new choice", () => {
		const onThemeChange = vi.fn();
		renderMonitor({ onThemeChange });
		fireEvent.click(screen.getByRole("button", { name: "Light" }));
		expect(onThemeChange).toHaveBeenCalledWith("light");
		expect(onThemeChange).toHaveBeenCalledTimes(1);
	});

	it("shows icons, named for screen readers and on hover", () => {
		renderMonitor({ onThemeChange: () => {} });
		for (const name of ["System", "Light", "Dark"]) {
			const button = screen.getByRole("button", { name });
			expect(button.textContent).toBe("");
			expect(button.querySelector("svg")?.getAttribute("aria-hidden")).toBe(
				"true",
			);
			expect(button.getAttribute("data-label")).toBe(name);
		}
	});

	it("is left out without a handler (the popover) and in the detail view", () => {
		renderMonitor();
		expect(screen.queryByRole("group", { name: "Theme" })).toBeNull();
		renderMonitor({ view: "claude", onThemeChange: () => {} });
		expect(screen.queryByRole("group", { name: "Theme" })).toBeNull();
	});
});

describe("refresh button", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it("asks for fresh numbers and spins for at least 600 ms", () => {
		const onRefresh = vi.fn();
		renderMonitor({ onRefresh });
		const button = screen.getByRole("button", { name: "Re-read local data" });
		expect(button.getAttribute("aria-busy")).toBe("false");
		fireEvent.click(button);
		expect(onRefresh).toHaveBeenCalledTimes(1);
		expect(button.getAttribute("aria-busy")).toBe("true");
		act(() => {
			vi.advanceTimersByTime(599);
		});
		expect(button.getAttribute("aria-busy")).toBe("true");
		act(() => {
			vi.advanceTimersByTime(1);
		});
		expect(button.getAttribute("aria-busy")).toBe("false");
	});

	it("spins while the source is refreshing", () => {
		renderMonitor({ onRefresh: () => {}, refreshing: true });
		expect(
			screen
				.getByRole("button", { name: "Re-read local data" })
				.getAttribute("aria-busy"),
		).toBe("true");
	});

	it("is left out without a handler and in the detail view", () => {
		renderMonitor();
		expect(
			screen.queryByRole("button", { name: "Re-read local data" }),
		).toBeNull();
		renderMonitor({ view: "codex", onRefresh: () => {} });
		expect(
			screen.queryByRole("button", { name: "Re-read local data" }),
		).toBeNull();
	});
});
