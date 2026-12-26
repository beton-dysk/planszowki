import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { apply, create, pending } from "../src/core/core.js";
import { discoverGames } from "../src/discover.js";
import { BundleError, bundleSource, CORE_TYPES, MAX_SOURCE_BYTES } from "../src/gates/bundle.js";
import { runGates, type GateFailure, type GateOptions } from "../src/gates/run.js";
import { rules as example } from "../src/games/example/rules.js";
import { Sandbox } from "../src/sandbox/sandbox.js";
import { gameSource } from "./game-source.js";

// Generated games look like the built-in sources, so those serve as input.
const read = (id: string) => readFile(new URL(`../../src/games/${id}/rules.ts`, import.meta.url), "utf8");
const good = await read("example");

/** The example source with one piece replaced. */
function variant(search: string, replacement: string): string {
  assert.ok(good.includes(search), `the example has no ${search}`);
  return good.replace(search, () => replacement);
}

async function fails(source: string, options: GateOptions = {}): Promise<GateFailure> {
  const report = await runGates(source, { games: 3, ...options });
  assert.ok(!report.ok, "the gates passed");
  return report.failure;
}

/** Plays the reported moves in the host copy of the example, which must be possible. */
function reproducible({ players, seed, moves }: GateFailure): void {
  const state = create(example, players!, seed!);
  for (const index of moves.slice(0, -1)) apply(example, state, index);
  assert.ok(pending(example, state));
}

for (const game of await discoverGames()) {
  test(`the source of ${game.meta.id} passes the gates`, async () => {
    const report = await runGates(gameSource(game.meta.id), { games: 1 });
    assert.ok(report.ok, JSON.stringify(!report.ok && report.failure));
    assert.deepEqual(report.meta, game.meta);
  });
}

test("a generated game is played through the sandbox like a built-in one", async () => {
  const report = await runGates(good, { games: 2 });
  assert.ok(report.ok);
  const sandbox = new Sandbox(report.script);
  assert.deepEqual(await sandbox.meta(), example.meta);
  const direct = create(example, 3, 7);
  let inside = await sandbox.create(3, 7);
  while (!inside.result) {
    assert.deepEqual(await sandbox.pending(inside), pending(example, direct));
    assert.deepEqual(await sandbox.view(inside, 1), example.view(direct, 1));
    inside = await sandbox.apply(inside, 0);
    apply(example, direct, 0);
    assert.deepEqual(inside, direct);
  }
});

const forbidden = [
  `import fs from "node:fs";`,
  `import { readFileSync } from "fs";`,
  `import "node:child_process";`,
  `import { build } from "esbuild";`,
  `import x from "./rules.js";`,
  `import x from "../example/rules.js";`,
  `import { create } from "../../core/core.js";`,
  `import x from "/etc/hostname";`,
  `import x from "../../../../.env";`,
  `import x from "data:text/javascript,export default 1";`,
  `import x from "https://example.com/x.js";`,
  `export * from "../../../package.json";`,
  `import x = require("node:fs");`,
  `const x = require("node:fs");`,
  `const x = require.resolve("node:fs");`,
  `const x = await import("node:fs");`,
  `const x = import("${CORE_TYPES}");`,
  `const n = "package"; const x = require("../../../" + n);`,
  "const n = 'x'; const x = require(`./${n}`);",
  "const n = 'x'; const x = () => import(`./${n}.json`);",
  `const x = (n: string) => import(n);`,
  `const x = (n: string) => require(n);`,
  `const x = requ\\u0069re("node:fs");`,
];

test("imports of node modules, relative and absolute paths are rejected", async () => {
  for (const line of forbidden) {
    await assert.rejects(bundleSource(`${line}\n${good}`), BundleError, line);
  }
  assert.equal((await fails(`import fs from "node:fs";\n${good}`)).gate, "bundle");
});

test("the core types may be imported by value, syntax errors and large sources may not pass", async () => {
  assert.ok((await runGates(`import * as t from "${CORE_TYPES}";\n${good}\nexport const u = t;`, { games: 1 })).ok);
  assert.match((await fails("export const rules = {")).message, /line 1/);
  assert.match((await fails(`${good}//${"x".repeat(MAX_SOURCE_BYTES)}`)).message, /over/);
});

test("a source without rules or with bad meta is rejected", async () => {
  assert.equal((await fails("export const nothing = 1;")).gate, "load");
  assert.equal((await fails(variant("max: 4", "max: 1000000"))).gate, "meta");
  assert.equal((await fails(`for (;;) {}\n${good}`, { timeoutMs: 300 })).gate, "timeout");
});

test("the code runs without host globals and cannot change built-ins or keep globals", async () => {
  const probe = variant(
    "hand: hands[seat]!,",
    `hand: hands[seat]!,
      host: Function("return [typeof process, typeof require, typeof fetch, typeof __note, typeof __lab]")(),`,
  );
  const report = await runGates(probe, { games: 1 });
  assert.ok(report.ok, JSON.stringify(!report.ok && report.failure));
  const sandbox = new Sandbox(report.script);
  const view = await sandbox.view<{ host: string[] }>(await sandbox.create(2, 1), 0);
  assert.deepEqual(view.host, Array(5).fill("undefined"));

  for (const tamper of [
    `JSON.stringify = () => "0";`,
    `Array.prototype.findIndex = () => -1;`,
    `(globalThis as any).leaked = 1;`,
    `Object.defineProperty(globalThis, "__call", { value: () => "1" });`,
  ]) {
    assert.equal((await fails(`${tamper}\n${good}`)).gate, "load", tamper);
  }
  assert.equal((globalThis as Record<string, unknown>).leaked, undefined);
});

test("redefining globals does not fool the gates", async () => {
  // QuickJS allows this even on the frozen global object.
  // Every global but the two that the example needs itself.
  const tamper = `{
    const define = Object.defineProperty;
    const names = Object.getOwnPropertyNames(globalThis).filter((n) => n !== "Array" && n !== "Math");
    for (const name of names) define(globalThis, name, { value: { stringify: () => "0", parse: () => [] } });
  }`;
  const leaking = variant("hand: hands[seat]!,", "hand: hands[seat]!, hands,");
  const failure = await fails(`${leaking}\n${tamper}`);
  assert.deepEqual([failure.gate, failure.fn], ["hidden-info", "view"]);
});

test("a leaking view is reported with a way to reproduce it", async () => {
  const failure = await fails(variant("hand: hands[seat]!,", "hand: hands[seat]!, hands,"));
  assert.equal(failure.gate, "hidden-info");
  assert.equal(failure.fn, "view");
  assert.match(failure.message, /view of seat/);
  assert.deepEqual([failure.players, failure.seed, failure.moves], [2, 1, []]);
});

test("a leaking event is reported", async () => {
  const failure = await fails(variant(`card: move.card });`, `card: move.card, hands: s.data.hands });`));
  assert.equal(failure.gate, "events");
  assert.equal(failure.fn, "apply:play");
  reproducible(failure);
});

test("an endless loop is stopped and located", async () => {
  const failure = await fails(variant("s.data.table = [];", "s.data.table = []; if (!s.data.deck.length || s.data.discard.length > 2) for (;;) {}"), {
    timeoutMs: 1000,
  });
  assert.equal(failure.gate, "timeout");
  assert.equal(failure.fn, "run:resolve");
  assert.deepEqual([failure.players, failure.seed], [2, 1]);
  assert.ok(failure.moves.length > 0);
  reproducible(failure);
});

test("a memory bomb is stopped and located", async () => {
  const bomb = "const a: number[][] = []; for (;;) a.push(new Array(100000).fill(1));";
  const failure = await fails(variant("s.data.table.push(", `${bomb} s.data.table.push(`), { timeoutMs: 30_000 });
  assert.equal(failure.gate, "memory");
  assert.equal(failure.fn, "apply:play");
  assert.equal(failure.moves.length, 1);
});

test("a broken invariant is reported", async () => {
  const failure = await fails(variant("s.data.discard.push(", "s.data.discard.pop(); s.data.discard.push("));
  assert.equal(failure.gate, "invariants");
  assert.equal(failure.fn, "run:resolve");
  assert.match(failure.message, /invariant/);
  reproducible(failure);
});

test("an exception, a rule loop, unseeded randomness and unserialisable state are reported", async () => {
  const thrown = await fails(variant("const best =", "if (s.data.table.length) throw new Error('boom'); const best ="));
  assert.deepEqual([thrown.gate, thrown.fn, thrown.message], ["error", "run:resolve", "boom"]);

  const loop = await fails(variant("const best =", "return fx.push({ kind: 'resolve' }); const best ="));
  assert.equal(loop.gate, "terminates");

  const random = await fails(variant("return { deck,", "return { noise: Math.random(), deck,"));
  assert.deepEqual([random.gate, random.fn], ["determinism", "run:resolve"]);

  const set = await fails(variant("return { deck,", "return { seen: new Set(), deck,"));
  assert.deepEqual([set.gate, set.fn], ["json-state", "setup"]);

  const changing = await fails(variant("return {\n      hand:", "s.data.tricks.push(0); return {\n      hand:"));
  assert.deepEqual([changing.gate, changing.fn], ["pure-reads", "view"]);
});

test("the whole run has a deadline", async () => {
  assert.match((await fails(good, { totalMs: 0 })).message, /took over/);
});
