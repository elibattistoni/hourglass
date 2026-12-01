import { fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { renderMonitor } from "./helpers";

const pressed = () =>
	within(screen.getByRole("group", { name: "Theme" }))
		.getAllByRole("button")
		.map((b) => `${b.textContent}:${b.getAttribute("aria-pressed")}`);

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

	it("is left out without a handler (the popover) and in the detail view", () => {
		renderMonitor();
		expect(screen.queryByRole("group", { name: "Theme" })).toBeNull();
		renderMonitor({ view: "claude", onThemeChange: () => {} });
		expect(screen.queryByRole("group", { name: "Theme" })).toBeNull();
	});
});
