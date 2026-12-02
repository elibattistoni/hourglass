import { createInterface } from "node:readline/promises";
import type { Readable, Writable } from "node:stream";

/**
 * Asks a yes/no question in the terminal. Yes only for "y" or "yes"; Enter,
 * anything else, Ctrl+C and Ctrl+D count as no.
 *
 * Ctrl+C aborts the question through its signal. Closing readline alone
 * left the question pending on Node 26, and Node then exited with code 13
 * ("unsettled top-level await").
 */
export async function askYesNo(
	input: Readable,
	output: Writable,
	question: string,
): Promise<boolean> {
	const prompt = createInterface({ input, output, terminal: true });
	const cancel = new AbortController();
	prompt.once("SIGINT", () => cancel.abort());
	prompt.once("close", () => cancel.abort());
	try {
		const answer = await prompt.question(question, { signal: cancel.signal });
		return /^y(es)?$/i.test(answer.trim());
	} catch {
		output.write("\n");
		return false;
	} finally {
		prompt.close();
	}
}
