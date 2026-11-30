import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { writeSnapshot } from "../src/snapshot.js";

// A fixed "random" suffix, so the test can put a file at the temp path first.
vi.mock("node:crypto", () => ({
	randomBytes: (size: number) => Buffer.alloc(size, 0xab),
}));

const TEMP = `.claude-rate-limits.json.${"ab".repeat(8)}.tmp`;

let root: string;
beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), "aum-collision-"));
});
afterEach(async () => {
	await rm(root, { recursive: true, force: true });
});

it("leaves a file it didn't create at the temp path alone", async () => {
	const dir = join(root, "cache");
	await mkdir(dir, { mode: 0o700 });
	await writeFile(join(dir, TEMP), "not ours");
	await expect(writeSnapshot(dir, "{}")).rejects.toThrow(/EEXIST/);
	expect(await readFile(join(dir, TEMP), "utf8")).toBe("not ours");
});
