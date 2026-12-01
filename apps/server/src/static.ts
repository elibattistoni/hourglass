import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { extname, join, sep } from "node:path";

const CONTENT_TYPES: Readonly<Record<string, string>> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".map": "application/json; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".ico": "image/x-icon",
	".woff2": "font/woff2",
	".txt": "text/plain; charset=utf-8",
};

/**
 * The file under `root` that the URL path `pathname` points to, or `null`
 * when the path is not allowed: `..` or hidden segments (e.g. `.env`),
 * backslashes, NUL bytes or broken percent-encoding. `/` and paths ending in
 * `/` map to `index.html`.
 */
export function resolveStaticPath(
	root: string,
	pathname: string,
): string | null {
	let decoded: string;
	try {
		decoded = decodeURIComponent(pathname);
	} catch {
		return null;
	}
	if (!decoded.startsWith("/") || /[\\\0]/.test(decoded)) return null;
	const segments = decoded.split("/").filter((segment) => segment !== "");
	if (segments.some((segment) => segment.startsWith("."))) return null;
	if (decoded.endsWith("/")) segments.push("index.html");
	return join(root, ...segments);
}

/**
 * Serves one file of the built UI. Answers 404 for anything that isn't a
 * regular file inside `root`, including links that lead outside it.
 */
export async function serveStatic(
	root: string,
	pathname: string,
	res: ServerResponse,
	headOnly: boolean,
	headers: Record<string, string>,
): Promise<void> {
	const notFound = () => {
		res.writeHead(404, {
			...headers,
			"Content-Type": "text/plain; charset=utf-8",
		});
		res.end(headOnly ? undefined : "Not found\n");
	};

	const path = resolveStaticPath(root, pathname);
	if (path === null) return notFound();

	let body: Buffer;
	try {
		// A link inside the build (or a linked parent folder) must not lead
		// outside it.
		const [realRoot, realFile] = await Promise.all([
			realpath(root),
			realpath(path),
		]);
		if (!realFile.startsWith(realRoot + sep)) return notFound();
		// Same hidden-file rule for where a link inside the build leads.
		const inside = realFile.slice(realRoot.length + 1).split(sep);
		if (inside.some((segment) => segment.startsWith("."))) return notFound();
		const file = await open(
			realFile,
			constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
		);
		try {
			if (!(await file.stat()).isFile()) return notFound();
			body = await file.readFile();
		} finally {
			await file.close();
		}
	} catch {
		return notFound();
	}

	res.writeHead(200, {
		...headers,
		"Content-Type":
			CONTENT_TYPES[extname(path).toLowerCase()] ?? "application/octet-stream",
		"Content-Length": String(body.length),
		"Cache-Control": "no-cache",
	});
	res.end(headOnly ? undefined : body);
}
