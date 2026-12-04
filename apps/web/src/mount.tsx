import "@ai-usage-monitor/ui/styles.css";
import type { ThemePreference } from "@ai-usage-monitor/ui";
import { type ReactNode, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { applyTheme, browserStorage, loadTheme } from "./theme";

/**
 * Renders the page's app into `#root`, in the saved theme or the page's
 * default (`defaultTheme`, which the app must be given too).
 */
export function mount(
	app: ReactNode,
	defaultTheme: ThemePreference = "system",
): void {
	// The theme before the first render, so the page doesn't flash another
	// theme first.
	applyTheme(
		document.documentElement,
		loadTheme(browserStorage(), defaultTheme),
	);
	const root = document.getElementById("root");
	if (root === null) throw new Error("index.html has no #root element");
	createRoot(root).render(<StrictMode>{app}</StrictMode>);
}
