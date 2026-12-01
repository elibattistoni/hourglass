import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Tip } from "../src/Tip";

function setup() {
	render(
		<Tip className="wr" tip="Wednesday 2 December 2026, 16:00">
			Resets Wed 16:00
		</Tip>,
	);
	const target = screen.getByText("Resets Wed 16:00");
	const tip = screen.getByRole("tooltip", { hidden: true });
	const wrapper = target.parentElement as HTMLElement;
	const open = () => tip.hasAttribute("data-open");
	return { target, tip, wrapper, open };
}

// WCAG 1.4.13 (content on hover or focus): it stays while hovered or
// focused, the pointer can move onto it, and Escape dismisses it.
describe("Tip", () => {
	it("is described by the tooltip and reachable by keyboard", () => {
		const { target, tip } = setup();
		expect(target.tabIndex).toBe(0);
		expect(target.getAttribute("aria-describedby")).toBe(tip.id);
	});

	it("stays open while focused, even when the pointer comes and goes", () => {
		const { target, wrapper, open } = setup();
		fireEvent.focus(target);
		expect(open()).toBe(true);
		fireEvent.mouseEnter(wrapper);
		fireEvent.mouseLeave(wrapper);
		expect(open()).toBe(true);
		fireEvent.blur(target);
		expect(open()).toBe(false);
	});

	it("stays open while hovered, even when focus leaves", () => {
		const { target, wrapper, open } = setup();
		fireEvent.mouseEnter(wrapper);
		fireEvent.focus(target);
		fireEvent.blur(target);
		expect(open()).toBe(true);
		fireEvent.mouseLeave(wrapper);
		expect(open()).toBe(false);
	});

	it("lets the pointer move onto the tooltip itself", () => {
		const { tip, wrapper } = setup();
		// The tooltip is inside the hover area, so moving onto it doesn't
		// count as leaving.
		expect(wrapper.contains(tip)).toBe(true);
	});

	it("closes on Escape, also when only hovered, and opens again on the next hover", () => {
		const { target, wrapper, open } = setup();
		fireEvent.mouseEnter(wrapper);
		fireEvent.keyDown(document, { key: "Escape" });
		expect(open()).toBe(false);
		fireEvent.mouseLeave(wrapper);
		fireEvent.mouseEnter(wrapper);
		expect(open()).toBe(true);
		fireEvent.mouseLeave(wrapper);
		fireEvent.focus(target);
		fireEvent.keyDown(target, { key: "Escape" });
		expect(open()).toBe(false);
		fireEvent.blur(target);
		fireEvent.focus(target);
		expect(open()).toBe(true);
	});
});
