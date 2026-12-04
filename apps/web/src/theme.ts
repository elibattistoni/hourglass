/**
 * The theme picked with the System / Light / Dark switch, remembered in this
 * browser. `system` follows the operating system's setting. Each page has its
 * own storage key and a default for when nothing is saved: `system` for the
 * local app, `dark` for the demo (it continues the dark product page).
 */
import type { ThemePreference } from "@ai-usage-monitor/ui";

/** Where a page saves its theme, and its theme when nothing is saved. */
export type ThemeSetup = {
	readonly key: string;
	readonly fallback: ThemePreference;
};

export const THEME_KEY = "ai-usage-monitor:theme";

/** The local app: follows the system unless a theme is picked. */
export const APP_THEME: ThemeSetup = { key: THEME_KEY, fallback: "system" };

/**
 * The demo: dark unless a theme is picked. Its own key, so the demo and the
 * app (both on Vite's default ports in development) can't erase each other's
 * choice: the demo saves dark as nothing, the app saves system as nothing.
 */
export const DEMO_THEME: ThemeSetup = {
	key: "ai-usage-monitor:demo-theme",
	fallback: "dark",
};

function isTheme(value: unknown): value is ThemePreference {
	return value === "system" || value === "light" || value === "dark";
}

/** The saved theme, or the page's default when none is saved or storage is blocked. */
export function loadTheme(
	storage: Pick<Storage, "getItem"> | null,
	setup: ThemeSetup = APP_THEME,
): ThemePreference {
	try {
		const saved = storage?.getItem(setup.key);
		return isTheme(saved) ? saved : setup.fallback;
	} catch {
		return setup.fallback;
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
	setup: ThemeSetup = APP_THEME,
): void {
	try {
		if (theme === setup.fallback) storage?.removeItem(setup.key);
		else storage?.setItem(setup.key, theme);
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
