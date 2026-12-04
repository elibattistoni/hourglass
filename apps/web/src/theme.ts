/**
 * The theme picked with the System / Light / Dark switch, remembered in this
 * browser. `system` follows the operating system's setting. Each page has a
 * default for when nothing is saved: `system` for the local app, `dark` for
 * the demo (it continues the dark product page).
 */
import type { ThemePreference } from "@ai-usage-monitor/ui";

export const THEME_KEY = "ai-usage-monitor:theme";

function isTheme(value: unknown): value is ThemePreference {
	return value === "system" || value === "light" || value === "dark";
}

/** The saved theme, or the page's default when none is saved or storage is blocked. */
export function loadTheme(
	storage: Pick<Storage, "getItem"> | null,
	fallback: ThemePreference = "system",
): ThemePreference {
	try {
		const saved = storage?.getItem(THEME_KEY);
		return isTheme(saved) ? saved : fallback;
	} catch {
		return fallback;
	}
}

/**
 * Saves the theme; does nothing when storage is blocked (private windows).
 * The page's default is saved as nothing, so `system` is saved on a page
 * whose default is another theme.
 */
export function saveTheme(
	storage: Pick<Storage, "setItem" | "removeItem"> | null,
	theme: ThemePreference,
	fallback: ThemePreference = "system",
): void {
	try {
		if (theme === fallback) storage?.removeItem(THEME_KEY);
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
