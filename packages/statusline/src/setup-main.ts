/**
 * Entry point for `pnpm statusline:install | uninstall | status` (see
 * `setup.ts`). Run after `pnpm build`.
 */
import { homedir } from "node:os";
import { stdin, stdout } from "node:process";
import { fileURLToPath } from "node:url";
import { askYesNo } from "./ask.js";
import { runSetup } from "./setup.js";

process.exitCode = await runSetup(process.argv.slice(2), {
	env: process.env,
	homeDir: homedir(),
	// dist/setup-main.js → dist/main.js, the script the status line runs.
	scriptPath: fileURLToPath(new URL("./main.js", import.meta.url)),
	out: (text) => process.stdout.write(text),
	err: (text) => process.stderr.write(text),
	// Ask only in a terminal; in a script, --replace is needed instead.
	confirm:
		stdin.isTTY && stdout.isTTY
			? (question) => askYesNo(stdin, stdout, question)
			: null,
});
