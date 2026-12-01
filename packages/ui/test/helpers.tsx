import { render } from "@testing-library/react";
import type { Connection } from "../src/connection";
import { SAMPLE_NOW, SAMPLE_TOKENS, sampleSnapshot } from "../src/samples";
import { UsageMonitor, type UsageMonitorProps } from "../src/UsageMonitor";

export const LIVE: Connection = { state: "live" };

export function props(
	overrides: Partial<UsageMonitorProps> = {},
): UsageMonitorProps {
	return {
		snapshot: sampleSnapshot(),
		connection: LIVE,
		now: SAMPLE_NOW,
		view: "glance",
		onOpen: () => {},
		onBack: () => {},
		onRetry: () => {},
		tokens: SAMPLE_TOKENS,
		...overrides,
	};
}

export function renderMonitor(overrides: Partial<UsageMonitorProps> = {}) {
	const p = props(overrides);
	const result = render(<UsageMonitor {...p} />);
	return {
		...result,
		rerenderWith: (more: Partial<UsageMonitorProps>) =>
			result.rerender(<UsageMonitor {...p} {...more} />),
	};
}

/** The card whose heading is `name`. */
export function card(container: HTMLElement, name: string): HTMLElement {
	const found = [...container.querySelectorAll<HTMLElement>(".card")].find(
		(c) => c.querySelector("h2")?.textContent === name,
	);
	if (found === undefined) throw new Error(`no ${name} card`);
	return found;
}

/** A card's limit rows, 5 hours first. */
export function rows(cardEl: HTMLElement): HTMLElement[] {
	return [...cardEl.querySelectorAll<HTMLElement>(".li")];
}

/**
 * Visible text without tooltips and screen-reader-only text, with a space
 * between elements (as they read), spaces collapsed.
 */
export function text(el: Element): string {
	const copy = el.cloneNode(true) as Element;
	for (const hidden of copy.querySelectorAll(".tip-text, .sr-only")) {
		hidden.remove();
	}
	const read = (node: Node): string =>
		node.nodeType === Node.TEXT_NODE
			? (node.textContent ?? "")
			: ` ${[...node.childNodes].map(read).join("")} `;
	return read(copy)
		.replace(/\s+/g, " ")
		.replace(/ ([.,;:…])/g, "$1")
		.trim();
}
