import { describe, expect, it } from "vitest";
import {
	APP_THEME,
	applyTheme,
	DEMO_THEME,
	loadTheme,
	saveTheme,
	THEME_KEY,
} from "../src/theme";

function memory(initial: Record<string, string> = {}) {
	const data = new Map(Object.entries(initial));
	return {
		data,
		getItem: (k: string) => data.get(k) ?? null,
		setItem: (k: string, v: string) => void data.set(k, v),
		removeItem: (k: string) => void data.delete(k),
	};
}

const blocked = {
	getItem: (): string | null => {
		throw new Error("blocked");
	},
	setItem: () => {
		throw new Error("blocked");
	},
	removeItem: () => {
		throw new Error("blocked");
	},
};

describe("loadTheme", () => {
	it("returns the saved theme", () => {
		expect(loadTheme(memory({ [THEME_KEY]: "dark" }))).toBe("dark");
		expect(loadTheme(memory({ [THEME_KEY]: "light" }))).toBe("light");
	});

	it("falls back to system when nothing valid is saved or storage is blocked", () => {
		expect(loadTheme(memory())).toBe("system");
		expect(loadTheme(memory({ [THEME_KEY]: "purple" }))).toBe("system");
		expect(loadTheme(null)).toBe("system");
		expect(loadTheme(blocked)).toBe("system");
	});

	it("reads the demo's own key and falls back to dark there", () => {
		const key = DEMO_THEME.key;
		expect(loadTheme(memory(), DEMO_THEME)).toBe("dark");
		expect(loadTheme(memory({ [key]: "purple" }), DEMO_THEME)).toBe("dark");
		expect(loadTheme(blocked, DEMO_THEME)).toBe("dark");
		expect(loadTheme(memory({ [key]: "system" }), DEMO_THEME)).toBe("system");
		expect(loadTheme(memory({ [key]: "light" }), DEMO_THEME)).toBe("light");
		// The app's saved choice doesn't leak into the demo, nor the other way.
		expect(loadTheme(memory({ [THEME_KEY]: "light" }), DEMO_THEME)).toBe(
			"dark",
		);
		expect(loadTheme(memory({ [key]: "light" }), APP_THEME)).toBe("system");
	});
});

describe("saveTheme", () => {
	it("saves light and dark, and forgets the choice for system", () => {
		const s = memory();
		saveTheme(s, "dark");
		expect(s.data.get(THEME_KEY)).toBe("dark");
		saveTheme(s, "system");
		expect(s.data.has(THEME_KEY)).toBe(false);
	});

	it("in the demo, saves system and forgets the choice for dark, under its own key", () => {
		const s = memory();
		saveTheme(s, "system", DEMO_THEME);
		expect(s.data.get(DEMO_THEME.key)).toBe("system");
		saveTheme(s, "dark", DEMO_THEME);
		expect(s.data.has(DEMO_THEME.key)).toBe(false);
	});

	it("keeps the app's choice when the demo is used on the same origin", () => {
		// `dev` and `dev:demo` both default to port 5173.
		const s = memory({ [THEME_KEY]: "dark" });
		saveTheme(s, "dark", DEMO_THEME);
		saveTheme(s, "light", DEMO_THEME);
		expect(s.data.get(THEME_KEY)).toBe("dark");
		expect(loadTheme(s)).toBe("dark");
	});

	it("doesn't throw when storage is blocked", () => {
		expect(() => saveTheme(blocked, "light")).not.toThrow();
	});
});

describe("applyTheme", () => {
	it("sets data-theme for light and dark and removes it for system", () => {
		const root = document.createElement("html");
		applyTheme(root, "dark");
		expect(root.dataset.theme).toBe("dark");
		applyTheme(root, "light");
		expect(root.dataset.theme).toBe("light");
		applyTheme(root, "system");
		expect(root.hasAttribute("data-theme")).toBe(false);
	});
});
