/**
 * The theme picked with the System / Light / Dark switch, remembered in this
 * browser. `system` (the default) follows the operating system's setting.
 */
import type { ThemePreference } from "@ai-usage-monitor/ui";

export const THEME_KEY = "ai-usage-monitor:theme";

function isTheme(value: unknown): value is ThemePreference {
	return value === "system" || value === "light" || value === "dark";
}

/** The saved theme, or `system` when none is saved or storage is blocked. */
export function loadTheme(
	storage: Pick<Storage, "getItem"> | null,
): ThemePreference {
	try {
		const saved = storage?.getItem(THEME_KEY);
		return isTheme(saved) ? saved : "system";
	} catch {
		return "system";
	}
}

/** Saves the theme; does nothing when storage is blocked (private windows). */
export function saveTheme(
	storage: Pick<Storage, "setItem" | "removeItem"> | null,
	theme: ThemePreference,
): void {
	try {
		if (theme === "system") storage?.removeItem(THEME_KEY);
		else storage?.setItem(THEME_KEY, theme);
	} catch {
		// Not remembered; the switch still works for this page.
	}
}

/**
 * Applies the theme to the page: `data-theme` on `<html>` forces light or
 * dark (packages/ui/src/styles.css); without it the page follows the system.
 */
export function applyTheme(root: HTMLElement, theme: ThemePreference): void {
	if (theme === "system") delete root.dataset.theme;
	else root.dataset.theme = theme;
}

/** `localStorage`, or `null` where reading it throws. */
export function browserStorage(): Storage | null {
	try {
		return globalThis.localStorage ?? null;
	} catch {
		return null;
	}
}
