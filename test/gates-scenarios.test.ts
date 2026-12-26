import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { runBot } from "../src/gates/bot.js";
import { runScenarios } from "../src/gates/scenarios.js";
import { gameSource } from "./game-source.js";

const read = (id: string) => readFile(new URL(`../../src/games/${id}/rules.ts`, import.meta.url), "utf8");
const gems = gameSource("gems");
const example = await read("example");

/** A scenario test as a model would write it. */
const scenario = (body: string) => `
  import type { ScenarioTest } from "../../core/types.js";
  export const scenario: ScenarioTest = (t) => {${body}};
`;

/** "take-two" of the gems card: two of a colour need four in the bank. */
const takeTwo = (expected: boolean) =>
  scenario(`
    const state = t.start(2);
    state.data.bank.lapis = 3;
    const offered = t.pending(state)!.options.some((m) => m.type === "takeTwo" && m.color === "lapis");
    t.assert(offered === ${expected}, "two lapis tokens are ${expected ? "" : "not "}offered");
  `);

async function fails(source: string, timeoutMs?: number) {
  const report = await runScenarios(gems, [{ id: "case", source }], { timeoutMs });
  assert.ok(!report.ok, "the test passed");
  return report.failure;
}

test("true scenarios of the gems game pass", async () => {
  const taking = scenario(`
    const state = t.start(2);
    t.play(state, (m) => m.type === "takeTwo" && m.color === "soot");
    t.assert(state.data.players[0].tokens.soot === 2, "the tokens are taken");
    t.assert(t.view(state, 1).bank.soot === 2, "the bank has two left");
    t.assert(t.pending(state)!.seat === 1, "the other player is next");
  `);
  const report = await runScenarios(gems, [
    { id: "take-two", source: takeTwo(false) },
    { id: "taking", source: taking },
  ]);
  assert.deepEqual(report, { ok: true, passed: 2 });
});

test("a false scenario fails with a message", async () => {
  const failure = await fails(takeTwo(true));
  assert.equal(failure.gate, "scenario");
  assert.equal(failure.message, "scenario case: assertion failed: two lapis tokens are offered");
  assert.deepEqual([failure.players, failure.seed, failure.moves, failure.fn], [2, 1, [], null]);
});

test("a missing move, an empty test and a broken test are reported", async () => {
  const missing = await fails(scenario(`t.play(t.start(2), (m) => m.type === "buy");`));
  assert.equal(missing.gate, "scenario");
  assert.match(missing.message, /no legal move matches \(seat 0, step turn/);

  assert.match((await fails(scenario("t.start(2);"))).message, /asserts nothing/);
  assert.match((await fails("export const nothing = 1;")).message, /must export a function/);
  assert.equal((await fails(`import fs from "node:fs";`)).gate, "bundle");
});

test("an exception in the rules and an endless test are reported", async () => {
  const broken = await fails(
    scenario(`const state = t.start(2); state.data.market = null; t.play(state, () => true); t.assert(true, "");`),
  );
  assert.deepEqual([broken.gate, broken.fn], ["error", "options:turn"]);

  const endless = await fails(scenario("t.start(3, 5); for (;;) {}"), 500);
  assert.equal(endless.gate, "timeout");
  assert.deepEqual([endless.players, endless.seed], [3, 5]);
});

test("the bot report of the gems game runs within a time limit", async () => {
  const totalMs = 60_000;
  const started = Date.now();
  const result = await runBot(gems, { games: 2, playouts: 3, totalMs });
  // The last decision may run past the deadline.
  assert.ok(Date.now() - started < totalMs + 20_000);
  assert.ok(result.ok, JSON.stringify(!result.ok && result.failure));
  assert.ok(result.report.games >= 1);
  assert.ok(result.report.averageLength > 10);
  assert.ok(result.report.winRate >= 0 && result.report.winRate <= 1);
});

test("the bot stops at its time limit", async () => {
  const result = await runBot(gems, { totalMs: 0 });
  assert.ok(!result.ok);
  assert.equal(result.failure.gate, "timeout");
});

test("the bot gate fails games that never end and a seat that always wins", async () => {
  const unfinished = await runBot(example, { games: 1, maxDecisions: 3 });
  assert.ok(!unfinished.ok);
  assert.match(unfinished.failure.message, /never end/);
  assert.equal(unfinished.report!.unfinished, 1);

  assert.ok(example.includes("fx.end("));
  const rigged = example.replace("fx.end(", "fx.end({ winners: [0] }); void (");
  const result = await runBot(rigged, { games: 6, playouts: 2 });
  assert.ok(!result.ok);
  assert.match(result.failure.message, /seat 0 won all 6 games/);
});
