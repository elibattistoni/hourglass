import { describe, expect, it } from "vitest";
import { applyTheme, loadTheme, saveTheme, THEME_KEY } from "../src/theme";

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

	it("falls back to the page's default instead, when it has one (the demo: dark)", () => {
		expect(loadTheme(memory(), "dark")).toBe("dark");
		expect(loadTheme(memory({ [THEME_KEY]: "purple" }), "dark")).toBe("dark");
		expect(loadTheme(blocked, "dark")).toBe("dark");
		expect(loadTheme(memory({ [THEME_KEY]: "system" }), "dark")).toBe("system");
		expect(loadTheme(memory({ [THEME_KEY]: "light" }), "dark")).toBe("light");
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

	it("with a dark default, saves system and forgets the choice for dark", () => {
		const s = memory();
		saveTheme(s, "system", "dark");
		expect(s.data.get(THEME_KEY)).toBe("system");
		saveTheme(s, "dark", "dark");
		expect(s.data.has(THEME_KEY)).toBe(false);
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
