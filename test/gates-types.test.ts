import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { workerRunners } from "../src/gates/in-worker.js";
import { checkTypes, inspectSource } from "../src/gates/types.js";

const gems = await readFile(fileURLToPath(new URL("../../src/games/gems/rules.ts", import.meta.url)), "utf8");

test("the gems rules pass", async () => {
  assert.deepEqual(await checkTypes(gems), []);
});

test("a type error is reported with its line", async () => {
  const lines = await checkTypes('import type { Seat } from "../../core/types.js";\n\nexport const seat: Seat = "first";\n');
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, /^line 3: TS2322 /);
});

test("a syntax error is reported", async () => {
  const lines = await checkTypes("export const = ;\n");
  assert.match(lines[0]!, /^line 1: TS\d+ /);
});

test("there are no DOM or Node types", async () => {
  const lines = await checkTypes("export const a = document.title;\nexport const b = process.env;\n");
  assert.equal(lines.length, 2);
});

test("only the first few problems are returned", async () => {
  const source = Array.from({ length: 20 }, (_, i) => `export const n${i}: number = "x";`).join("\n");
  assert.equal((await checkTypes(source)).length, 5);
});

test("references and outside imports cannot read files", async () => {
  const dir = await mkdtemp(join(tmpdir(), "gate-"));
  try {
    const secret = join(dir, "secret.ts");
    await writeFile(secret, "export const value: number = 'TOPSECRET';\n");
    const sources = [
      `/// <reference path="${secret}" />\nexport {};\n`,
      '/// <reference types="node" />\nexport {};\n',
      '/// <reference lib="dom" />\nexport {};\n',
      `import { value } from "${secret}";\nexport const v = value;\n`,
      `// @ts-ignore\nimport { value } from "${secret}";\nexport const v = value;\n`,
      `export * from "${secret}";\n`,
      `export type T = typeof import("${secret}");\n`,
      `export const v = import("${secret}");\n`,
      `declare const require: (id: string) => unknown;\nexport const v = require("${secret}");\n`,
      'import { readFileSync } from "node:fs";\nexport const v = readFileSync;\n',
      'import { apply } from "../../core/core.js";\nexport const v = apply;\n',
    ];
    for (const source of sources) {
      const lines = await checkTypes(source);
      assert.ok(lines.length > 0, `accepted: ${source}`);
      assert.doesNotMatch(lines.join("\n"), /TOPSECRET/);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a compiler run over the time limit fails", async () => {
  const timeout = { name: "TypeCheckTimeout" };
  await assert.rejects(checkTypes(gems, { timeoutMs: 1 }), timeout);
  await assert.rejects(inspectSource(gems, () => null, { timeoutMs: 1 }), timeout);
});

test("the time limit also holds in the gate worker thread", async () => {
  await assert.rejects(workerRunners.checkTypes(gems, { timeoutMs: 1 }), { name: "TypeCheckTimeout" });
  assert.deepEqual(await workerRunners.checkTypes(gems), []);
  const { types } = await workerRunners.locate(gems, []);
  assert.ok(types.length > 0);
});
