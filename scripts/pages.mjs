// Puts the product page (apps/site/dist) and the demo (apps/web/dist-demo) into
// one folder for GitHub Pages, then checks it. Run after both builds:
// `pnpm build:pages` does all three steps.
//
//   dist-pages/        the product page
//   dist-pages/demo/   the demo, built with base /demo/
//
// The checks stop the deploy if the folder could publish the local app or
// break the demo: no code that connects to the local server, every path in the
// demo's page under /demo/, and the demo's page carrying its own policy.
import { cp, readdir, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const SITE = join(root, "apps/site/dist");
const DEMO = join(root, "apps/web/dist-demo");
const OUT = join(root, "dist-pages");

const problems = [];
const fail = (message) => problems.push(message);

async function exists(path) {
	try {
		await stat(path);
		return true;
	} catch {
		return false;
	}
}

for (const [name, dir] of [
	["product page", SITE],
	["demo", DEMO],
]) {
	if (!(await exists(join(dir, "index.html")))) {
		console.error(`No ${name} build in ${dir}: run pnpm build:pages.`);
		process.exit(1);
	}
}
if (await exists(join(SITE, "demo"))) {
	console.error(`${SITE}/demo exists: it would clash with the demo.`);
	process.exit(1);
}

await rm(OUT, { recursive: true, force: true });
await cp(SITE, OUT, { recursive: true });
await cp(DEMO, join(OUT, "demo"), { recursive: true });

const files = (await readdir(OUT, { recursive: true, withFileTypes: true }))
	.filter((entry) => entry.isFile())
	.map((entry) => join(entry.parentPath, entry.name));

for (const file of files) {
	const relative = file.slice(OUT.length + 1);
	if (relative.endsWith(".map")) fail(`${relative}: source map`);
	if (!/\.(html|js|css)$/.test(relative)) continue;
	const text = await readFile(file, "utf8");
	// The local app's stream: only the local build may hold it.
	if (text.includes("/api/"))
		fail(`${relative}: mentions /api/ (local app code)`);
}

const demoPage = await readFile(join(OUT, "demo/index.html"), "utf8");
for (const [, path] of demoPage.matchAll(/(?:src|href)="(\/[^"]*)"/g)) {
	if (!path.startsWith("/demo/"))
		fail(`demo/index.html: ${path} is outside /demo/`);
}
if (!demoPage.includes('http-equiv="Content-Security-Policy"')) {
	fail("demo/index.html: no Content-Security-Policy");
}
if (!demoPage.includes("/demo/assets/")) {
	fail("demo/index.html: no script or style from /demo/assets/");
}

if (problems.length > 0) {
	console.error(
		`dist-pages is not safe to publish:\n- ${problems.join("\n- ")}`,
	);
	process.exit(1);
}
console.log(
	`dist-pages: ${files.length} files, product page at /, demo at /demo/.`,
);
