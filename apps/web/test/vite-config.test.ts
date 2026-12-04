// @vitest-environment node
// The config reads files by path, which needs Node, not jsdom.
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { type ConfigEnv, resolveConfig, type UserConfig } from "vite";
import { describe, expect, it } from "vitest";
import config, {
	DEMO_CSP,
	DEMO_DESCRIPTION,
	DEMO_TITLE,
	demoEntry,
	demoPolicy,
	FONT_LICENCE_FILE,
	fontLicence,
	LIVE_ENTRY_FILE,
} from "../vite.config";

const configFor = (mode: string) =>
	(config as (env: ConfigEnv) => UserConfig)({ mode, command: "serve" });

/** The plugin's HTML rewrite, as Vite calls it. */
const rewrite = (html: string, path: string) =>
	(
		demoEntry.transformIndexHtml as {
			handler: (html: string, ctx: { path: string }) => string;
		}
	).handler(html, { path });

const load = (id: string) =>
	(demoEntry.load as (id: string) => unknown).call({}, id);

const INDEX = '<script type="module" src="/src/main.tsx"></script>';

const CONFIG_FILE = fileURLToPath(
	new URL("../vite.config.ts", import.meta.url),
);

/** The config as `vite preview --mode <mode>` resolves it. */
const previewConfig = (mode: string) =>
	resolveConfig(
		{ configFile: CONFIG_FILE, mode, logLevel: "silent" },
		"serve",
		"production",
		"production",
		true,
	);

describe("vite config", () => {
	it("builds and previews each mode from its own folder, the demo without /api", async () => {
		const demo = await previewConfig("demo");
		expect(demo.build.outDir).toBe("dist-demo");
		expect(demo.preview.proxy).toBeUndefined();
		const local = await previewConfig("production");
		expect(local.build.outDir).toBe("dist");
		expect(local.preview.proxy).toHaveProperty("/api");
	});

	it("proxies /api to the local server, except in demo mode", () => {
		expect(configFor("development").server?.proxy).toHaveProperty("/api");
		expect(configFor("demo").server?.proxy).toBeUndefined();
		expect(configFor("demo").plugins).toEqual([
			demoEntry,
			demoPolicy,
			fontLicence,
		]);
		expect(configFor("development").plugins).toEqual([fontLicence]);
	});

	it("serves the demo under /demo/ and the local app from the root", async () => {
		expect((await previewConfig("demo")).base).toBe("/demo/");
		expect((await previewConfig("production")).base).toBe("/");
	});

	it("gives the built demo page the local server's policy, as meta tags", async () => {
		const policy = demoPolicy.transformIndexHtml as (html: string) => string;
		const page = policy(
			'<html lang="en">\n\t<head>\n\t\t<meta charset="utf-8" />',
		);
		expect(demoPolicy.apply).toBe("build");
		expect(page).toContain(
			`<meta http-equiv="Content-Security-Policy" content="${DEMO_CSP}" />`,
		);
		expect(page).toContain('<meta name="referrer" content="no-referrer" />');
		// The same policy as the server's header, less what a meta can't set.
		const server = await readFile(
			fileURLToPath(new URL("../../server/src/server.ts", import.meta.url)),
			"utf8",
		);
		expect(server).toContain(`"${DEMO_CSP}; frame-ancestors 'none'"`);
	});

	it("puts the font's licence next to the font in every build", async () => {
		const emitted: unknown[] = [];
		await (fontLicence.generateBundle as (this: unknown) => Promise<void>).call(
			{ emitFile: (file: unknown) => emitted.push(file) },
		);
		expect(fontLicence.apply).toBe("build");
		expect(emitted).toEqual([
			{
				type: "asset",
				fileName: "assets/inter-tight-OFL.txt",
				source: await readFile(FONT_LICENCE_FILE, "utf8"),
			},
		]);
		expect(String((emitted[0] as { source: string }).source)).toMatch(
			/SIL Open Font License/,
		);
	});

	it("starts the demo's entry whatever address reached the page", () => {
		for (const path of ["/index.html", "/%69ndex.html", "//index.html", "/x"]) {
			expect(rewrite(INDEX, path)).toBe(
				'<script type="module" src="/src/demo/main.tsx"></script>',
			);
		}
		const gallery = '<script type="module" src="/src/gallery.tsx"></script>';
		expect(rewrite(gallery, "/gallery.html")).toBe(gallery);
	});

	it("names and describes the demo page, without the local app's title", () => {
		const page = `<head>\n\t\t<title>AI usage</title>\n${INDEX}</head>`;
		const demo = rewrite(page, "/");
		expect(demo).toContain(`<title>${DEMO_TITLE}</title>`);
		expect(demo).toContain(
			`<meta name="description" content="${DEMO_DESCRIPTION}" />`,
		);
		expect(demo).not.toContain("AI usage");
	});

	it("paints the demo dark from the start, before its script runs", () => {
		const page = `<!doctype html>\n<html lang="en">\n<head>${INDEX}</head></html>`;
		const demo = rewrite(page, "/");
		expect(demo).toContain('<html data-theme="dark" lang="en">');
		expect(demo).toContain('src="/src/demo/main.tsx"');
		// Only the dashboard page: the gallery sets a theme per frame.
		const gallery = `<html lang="en"><script type="module" src="/src/gallery.tsx"></script></html>`;
		expect(rewrite(gallery, "/gallery.html")).toBe(gallery);
	});

	it("refuses to load the local app's entry in demo mode", () => {
		expect(LIVE_ENTRY_FILE).toMatch(/apps\/web\/src\/main\.tsx$/);
		expect(() => load(LIVE_ENTRY_FILE)).toThrow(/local app/);
		expect(() => load(`${LIVE_ENTRY_FILE}?t=1`)).toThrow();
		// Only that file: the demo's entry and other packages' load as usual.
		expect(
			load(LIVE_ENTRY_FILE.replace("src/main", "src/demo/main")),
		).toBeNull();
		expect(load("/elsewhere/src/main.tsx")).toBeNull();
	});
});
