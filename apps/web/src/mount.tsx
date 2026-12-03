import "@ai-usage-monitor/ui/styles.css";
import { type ReactNode, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { applyTheme, browserStorage, loadTheme } from "./theme";

/** Renders the page's app into `#root`, in the saved theme. */
export function mount(app: ReactNode): void {
	// The saved theme before the first render, so the page doesn't flash the
	// system theme first.
	applyTheme(document.documentElement, loadTheme(browserStorage()));
	const root = document.getElementById("root");
	if (root === null) throw new Error("index.html has no #root element");
	createRoot(root).render(<StrictMode>{app}</StrictMode>);
}
