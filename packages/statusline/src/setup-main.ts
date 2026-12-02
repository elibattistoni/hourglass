/**
 * Entry point for `pnpm statusline:install | uninstall | status` (see
 * `setup.ts`). Run after `pnpm build`.
 */
import { homedir } from "node:os";
import { stdin, stdout } from "node:process";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { runSetup } from "./setup.js";

/** Yes only for "y" or "yes"; Ctrl+C and Ctrl+D count as no. */
async function ask(question: string): Promise<boolean> {
	const prompt = createInterface({ input: stdin, output: stdout });
	// Without a listener, readline only pauses on Ctrl+C and the question
	// waits forever. Closing makes the question fail, which counts as no.
	prompt.on("SIGINT", () => prompt.close());
	try {
		return /^y(es)?$/i.test((await prompt.question(question)).trim());
	} catch {
		stdout.write("\n");
		return false;
	} finally {
		prompt.close();
	}
}

process.exitCode = await runSetup(process.argv.slice(2), {
	env: process.env,
	homeDir: homedir(),
	// dist/setup-main.js → dist/main.js, the script the status line runs.
	scriptPath: fileURLToPath(new URL("./main.js", import.meta.url)),
	out: (text) => process.stdout.write(text),
	err: (text) => process.stderr.write(text),
	// Ask only in a terminal; in a script, --replace is needed instead.
	confirm: stdin.isTTY && stdout.isTTY ? ask : null,
});
