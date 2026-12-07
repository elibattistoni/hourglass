/**
 * Entry point for Claude Code's `statusLine` setting:
 * `node /path/to/hourglass/packages/statusline/dist/main.js`
 */
import { text } from "node:stream/consumers";
import { defaultSnapshotDir } from "@ai-usage-monitor/core/node";
import { statusLineMain } from "./statusline.js";

/** Resolves once `content` is handed to the OS (pipes are asynchronous on macOS). */
function write(stream: NodeJS.WriteStream, content: string): Promise<void> {
	if (content === "") return Promise.resolve();
	return new Promise((resolve) => {
		stream.write(content, () => resolve());
	});
}

const { stdout, stderr } = await statusLineMain(
	() => text(process.stdin),
	defaultSnapshotDir(),
	Math.floor(Date.now() / 1000),
);
await write(process.stderr, stderr);
await write(process.stdout, stdout);
// Exit now: a transcript lookup that missed its deadline may still be
// pending and would otherwise keep the process, and the status line, waiting.
process.exit();
