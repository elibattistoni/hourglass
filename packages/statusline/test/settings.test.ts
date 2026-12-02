import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
	commandFor,
	isOurs,
	parseSettings,
	shellQuote,
	withStatusLine,
} from "../src/settings.js";

const SCRIPT = "/Users/me/ai-usage-monitor/packages/statusline/dist/main.js";
const OURS = { type: "command", command: `node ${SCRIPT}` };
const OURS_JSON = `{
    "type": "command",
    "command": "node ${SCRIPT}"
  }`;

describe("shellQuote and commandFor", () => {
	it("leaves a plain path as is", () => {
		expect(commandFor(SCRIPT)).toBe(`node ${SCRIPT}`);
	});

	it.each([
		"/Users/me/My Projects/main.js",
		"/tmp/it's here/main.js",
		"/tmp/$HOME/`x`/main.js",
		'/tmp/a"b;c&d|e/main.js',
	])("quotes %s so the shell passes it unchanged", (path) => {
		const quoted = shellQuote(path);
		expect(quoted).not.toBe(path);
		expect(
			execFileSync("sh", ["-c", `printf %s ${quoted}`], { encoding: "utf8" }),
		).toBe(path);
	});
});

describe("isOurs", () => {
	it.each([
		OURS,
		{
			type: "command",
			command: `node '/a b/packages/statusline/dist/main.js'`,
		},
		{ type: "command", command: `  node  ${SCRIPT}  `, padding: 0 },
		{
			type: "command",
			command:
				"node /x/ai-usage-monitor-start/packages/statusline/dist/main.js",
		},
		{
			type: "command",
			command: commandFor("/tmp/it's here/packages/statusline/dist/main.js"),
		},
		{
			type: "command",
			command: 'node "/a b/packages/statusline/dist/main.js"',
		},
		// Shell whitespace around it.
		{ type: "command", command: `\t node ${SCRIPT}\n` },
	])("recognizes %j", (value) => {
		expect(isOurs(value)).toBe(true);
	});

	it.each([
		undefined,
		null,
		"node /x/packages/statusline/dist/main.js",
		[OURS],
		{ type: "static", command: OURS.command },
		{ command: OURS.command },
		{ type: "command", command: 42 },
		{ type: "command", command: "~/bin/statusline.sh" },
		{ type: "command", command: `nodex ${SCRIPT}` },
		{ type: "command", command: `bash -c 'node ${SCRIPT}; rm -rf x'` },
		{ type: "command", command: `node ${SCRIPT} --other` },
		{ type: "command", command: "node /x/packages/statusline/src/main.ts" },
		// Our script only as an argument to another one.
		{
			type: "command",
			command: "node /tmp/other-wrapper.js /r/packages/statusline/dist/main.js",
		},
		{
			type: "command",
			command: "node '/tmp/w.js' '/r/packages/statusline/dist/main.js'",
		},
		{ type: "command", command: `node --require /tmp/x.js ${SCRIPT}` },
		{ type: "command", command: `node $(echo ${SCRIPT})` },
		{ type: "command", command: `node "$HOME${SCRIPT}"` },
		{ type: "command", command: `node ${SCRIPT};rm x` },
		{ type: "command", command: "node #/x/packages/statusline/dist/main.js" },
		{
			type: "command",
			command: "node --import=/x/packages/statusline/dist/main.js",
		},
		{
			type: "command",
			command: "node '--import=/x/packages/statusline/dist/main.js'",
		},
		{ type: "command", command: "node /x*/packages/statusline/dist/main.js" },
		{ type: "command", command: "node /x?/packages/statusline/dist/main.js" },
		{ type: "command", command: "node\n/x/packages/statusline/dist/main.js" },
		{ type: "command", command: "node ~/x/packages/statusline/dist/main.js" },
		{ type: "command", command: "node x/packages/statusline/dist/main.js" },
		// A no-break space is part of the file name for the shell.
		{ type: "command", command: `node ${SCRIPT}\u00a0` },
		{ type: "command", command: `\u00a0node ${SCRIPT}` },
	])("doesn't claim %j", (value) => {
		expect(isOurs(value)).toBe(false);
	});
});

describe("parseSettings", () => {
	it("treats a missing file as empty settings", () => {
		expect(parseSettings(null)).toEqual({
			ok: true,
			settings: {},
			current: undefined,
		});
	});

	it("returns the current status line", () => {
		const parsed = parseSettings(JSON.stringify({ a: 1, statusLine: OURS }));
		expect(parsed).toMatchObject({ ok: true, current: OURS });
	});

	it.each([
		["", /valid JSON/],
		["{", /valid JSON/],
		['{"a": 1,}', /valid JSON/],
		["// comment\n{}", /valid JSON/],
		["﻿{}", /valid JSON/],
		["[]", /JSON object/],
		["null", /JSON object/],
		['"x"', /JSON object/],
		['{"statusLine": 1, "statusLine": 2}', /more than once/],
		['{"statusLine": 1, "status\\u004cine": 2}', /more than once/],
	])("refuses %j", (text, reason) => {
		const parsed = parseSettings(text);
		expect(parsed.ok).toBe(false);
		if (!parsed.ok) expect(parsed.reason).toMatch(reason);
	});

	it("never quotes the file in the error, only says where", () => {
		for (const text of [
			'{"KEY": sk-dummy-123}',
			'{"env": {"KEY": "sk-dummy-123" x}}',
			'{"KEY": "sk-dummy-123',
		]) {
			const parsed = parseSettings(text);
			expect(parsed.ok).toBe(false);
			if (!parsed.ok) expect(parsed.reason).not.toContain("dummy");
		}
		expect(parseSettings('{\n  "a": 1\n  "b": 2\n}')).toEqual({
			ok: false,
			reason: "it isn't valid JSON (line 3, column 3)",
		});
		// Line breaks that are only \r count as lines too.
		expect(parseSettings('{\r"a": 1\r"b": 2}')).toEqual({
			ok: false,
			reason: "it isn't valid JSON (line 3, column 1)",
		});
		// Text from the file that looks like a location isn't taken as one.
		expect(parseSettings('{"x": position 8}')).toEqual({
			ok: false,
			reason: "it isn't valid JSON",
		});
	});

	it("doesn't count a statusLine key inside another object", () => {
		expect(
			parseSettings('{"statusLine": 1, "x": {"statusLine": 2}}'),
		).toMatchObject({ ok: true, current: 1 });
	});
});

describe("withStatusLine", () => {
	it("writes a new file when there is none", () => {
		expect(withStatusLine(null, OURS)).toBe(
			`{\n  "statusLine": ${OURS_JSON}\n}\n`,
		);
		expect(withStatusLine(null, undefined)).toBe("{}\n");
	});

	it("adds the entry after the last one, leaving the rest byte for byte", () => {
		const text = `{
  "env": { "A": "1.0" },
  "n": 1.0,
  "big": 12345678901234567890,
  "e": 1E+2,
  "s": "caf\\u00e9 \\"}{[ ]",
  "theme": "dark"
}
`;
		expect(withStatusLine(text, OURS)).toBe(`{
  "env": { "A": "1.0" },
  "n": 1.0,
  "big": 12345678901234567890,
  "e": 1E+2,
  "s": "caf\\u00e9 \\"}{[ ]",
  "theme": "dark",
  "statusLine": ${OURS_JSON}
}
`);
	});

	it("follows the file's indent (tabs)", () => {
		const text = '{\n\t"theme": "dark"\n}';
		expect(withStatusLine(text, OURS)).toBe(
			`{\n\t"theme": "dark",\n\t"statusLine": {\n\t\t"type": "command",\n\t\t"command": "node ${SCRIPT}"\n\t}\n}`,
		);
	});

	it("stays on one line in a one-line file", () => {
		expect(withStatusLine('{"theme":"dark"}', OURS)).toBe(
			`{"theme":"dark","statusLine":${JSON.stringify(OURS)}}`,
		);
	});

	it("fills an empty object, keeping a one-line {} on one line", () => {
		expect(withStatusLine("{}\n", OURS)).toBe(
			`{"statusLine":${JSON.stringify(OURS)}}\n`,
		);
		expect(withStatusLine("{ }", "x")).toBe('{"statusLine":"x" }');
		expect(withStatusLine("{\t \t}\n", "x")).toBe('{"statusLine":"x"\t \t}\n');
		expect(withStatusLine("{\n\t\n}\n", "x")).toBe(
			'{\n  "statusLine": "x"\n\t\n}\n',
		);
		expect(withStatusLine("{\r\n}\r\n", "x")).toBe(
			'{\r\n  "statusLine": "x"\r\n}\r\n',
		);
		expect(withStatusLine(" {\n} ", { type: "command", command: "x" })).toBe(
			' {\n  "statusLine": {\n    "type": "command",\n    "command": "x"\n  }\n} ',
		);
	});

	it("keeps Windows line endings (CRLF)", () => {
		const text = '{\r\n  "theme": "dark"\r\n}\r\n';
		const added = withStatusLine(text, OURS);
		expect(added).toBe(
			`{\r\n  "theme": "dark",\r\n  "statusLine": ${OURS_JSON.replaceAll("\n", "\r\n")}\r\n}\r\n`,
		);
		expect(added.replaceAll("\r\n", "")).not.toContain("\n");
		const replaced = withStatusLine('{\r\n  "statusLine": 1\r\n}\r\n', OURS);
		expect(replaced.replaceAll("\r\n", "")).not.toContain("\n");
	});

	it("replaces only the value of an existing entry", () => {
		const text = `{
  "a": [1, 2],
  "statusLine": {"type": "command", "command": "~/bin/s.sh", "padding": 2},
  "b": {"statusLine": "nested"}
}
`;
		expect(withStatusLine(text, OURS)).toBe(`{
  "a": [1, 2],
  "statusLine": ${OURS_JSON},
  "b": {"statusLine": "nested"}
}
`);
	});

	it("finds a key written with escapes", () => {
		const text = '{"status\\u004cine": "old", "a": 1}';
		expect(withStatusLine(text, "new")).toBe(
			'{"status\\u004cine": "new", "a": 1}',
		);
	});

	it.each([
		[
			"in the middle",
			'{\n  "a": 1,\n  "statusLine": {"x": "}"},\n  "b": 2\n}\n',
			'{\n  "a": 1,\n  "b": 2\n}\n',
		],
		[
			"first",
			'{\n  "statusLine": [1, {"x": 2}],\n  "b": 2\n}\n',
			'{\n  "b": 2\n}\n',
		],
		["last", '{\n  "a": 1,\n  "statusLine": null\n}\n', '{\n  "a": 1\n}\n'],
		["the only one", '{\n  "statusLine": "x"\n}\n', "{}\n"],
		[
			"on one line",
			'{"a":true,"statusLine":-1.5e3,"b":false}',
			'{"a":true,"b":false}',
		],
		["missing", '{"a": 1}', '{"a": 1}'],
	])("removes the entry when it's %s", (_, text, expected) => {
		expect(withStatusLine(text, undefined)).toBe(expected);
	});

	it("throws on settings it can't edit", () => {
		expect(() => withStatusLine("[1]", OURS)).toThrow(/JSON object/);
		expect(() => withStatusLine("{", OURS)).toThrow(/valid JSON/);
	});
});
