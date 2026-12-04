import "@ai-usage-monitor/ui/styles.css";
import { type ReactNode, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import {
	APP_THEME,
	applyTheme,
	browserStorage,
	loadTheme,
	type ThemeSetup,
} from "./theme";

/**
 * Renders the page's app into `#root`, in the saved theme or the page's
 * default (`themeSetup`, which the app must be given too).
 */
export function mount(
	app: ReactNode,
	themeSetup: ThemeSetup = APP_THEME,
): void {
	// The theme before the first render, so the page doesn't flash another
	// theme first.
	applyTheme(document.documentElement, loadTheme(browserStorage(), themeSetup));
	const root = document.getElementById("root");
	if (root === null) throw new Error("index.html has no #root element");
	createRoot(root).render(<StrictMode>{app}</StrictMode>);
}
