import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { askYesNo } from "../src/ask.js";

/** A fake terminal: readline reads keys from it in raw mode, like a TTY. */
function fakeTerminal() {
	const input = Object.assign(new PassThrough(), {
		isTTY: true,
		setRawMode: () => input,
	});
	const output = new PassThrough();
	let shown = "";
	output.on("data", (chunk) => {
		shown += chunk;
	});
	return { input, output, shown: () => shown };
}

async function answer(keys: string): Promise<boolean> {
	const terminal = fakeTerminal();
	const result = askYesNo(
		terminal.input,
		terminal.output,
		"Replace it? [y/N] ",
	);
	terminal.input.write(keys);
	const value = await result;
	expect(terminal.shown()).toContain("Replace it? [y/N] ");
	return value;
}

describe("askYesNo", () => {
	it.each([["y\r"], ["Y\r"], ["yes\r"], [" YES \r"]])(
		"is yes for %j",
		async (keys) => {
			expect(await answer(keys)).toBe(true);
		},
	);

	it.each([["\r"], ["n\r"], ["no\r"], ["yep\r"], ["\x03"], ["\x04"]])(
		"is no for %j",
		async (keys) => {
			expect(await answer(keys)).toBe(false);
		},
	);

	it("is no when the input ends", async () => {
		const terminal = fakeTerminal();
		const result = askYesNo(terminal.input, terminal.output, "Replace? ");
		terminal.input.end();
		expect(await result).toBe(false);
	});
});
