import assert from "node:assert/strict";
import { test } from "node:test";
import { apply, create, pending } from "../src/core/core.js";
import { discoverGames } from "../src/discover.js";
import { bundleGame } from "../src/sandbox/bundle.js";
import { Sandbox, SandboxError } from "../src/sandbox/sandbox.js";

const MIB = 1024 * 1024;
const games = await discoverGames();

/** A script whose `view(state, seat)` runs `body`. */
const script = (body: string) => `globalThis.__call = (op, args) => { const [state, seat] = JSON.parse(args); ${body} };`;
const state = { players: 2, rng: 1, stack: [], result: null, events: [], data: null };

for (const game of games) {
  test(`${game.meta.id} plays to the end through the sandbox, like outside it`, async () => {
    const sandbox = new Sandbox(await bundleGame(game.meta.id));
    const players = game.meta.players.min;
    const direct = create(game, players, 7);
    let inside = await sandbox.create(players, 7);
    for (let move = 0; !inside.result; move++) {
      assert.ok(move < 10_000, "the game does not end");
      const decision = await sandbox.pending(inside);
      assert.deepEqual(decision, pending(game, direct));
      assert.deepEqual(await sandbox.view(inside, decision!.seat), game.view(direct, decision!.seat));
      const index = move % decision!.options.length;
      inside = await sandbox.apply(inside, index);
      apply(game, direct, index);
      assert.deepEqual(inside, direct);
    }
    assert.equal(await sandbox.pending(inside), null);
  });
}

test("an infinite loop is interrupted and the runtime replaced", async () => {
  const sandbox = new Sandbox(script("if (seat === 0) for (;;) {} return '1';"), { timeoutMs: 200 });
  await assert.rejects(sandbox.view(state, 0), { name: "SandboxError", message: /interrupted/ });
  assert.equal(await sandbox.view(state, 1), 1);
});

test("an infinite loop while loading is interrupted", async () => {
  await assert.rejects(new Sandbox("for (;;) {}", { timeoutMs: 200 }).view(state, 0), /interrupted/);
});

const bomb = script("if (seat === 0) { const a = []; for (;;) a.push(new Array(100000).fill(1)); } return '1';");

for (const [name, memoryBytes] of [["the default limits", undefined], ["the WASM maximum alone", 1024 * MIB]] as const) {
  test(`a memory bomb is stopped by ${name} and the host survives`, async () => {
    const sandbox = new Sandbox(bomb, { timeoutMs: 30_000, ...(memoryBytes && { memoryBytes }) });
    await assert.rejects(sandbox.view(state, 0), (error) => {
      assert.ok(error instanceof SandboxError);
      assert.doesNotMatch(error.message, /interrupted/);
      // Growth past the initial 16 MiB shows that QuickJS really uses the capped memory.
      assert.ok(error.wasmBytes > 16 * MIB && error.wasmBytes <= 64 * MIB, `WASM memory: ${error.wasmBytes}`);
      return true;
    });
    assert.equal(await sandbox.view(state, 1), 1);
  });
}

test("endless recursion hits the stack limit", async () => {
  const sandbox = new Sandbox(script("if (seat === 0) { const f = () => f() + 1; f(); } return '1';"));
  await assert.rejects(sandbox.view(state, 0), /stack/);
  assert.equal(await sandbox.view(state, 1), 1);
});

test("there are no host globals inside", async () => {
  const sandbox = new Sandbox(script("return JSON.stringify([typeof require, typeof process, typeof fetch]);"));
  assert.deepEqual(await sandbox.view(state, 0), ["undefined", "undefined", "undefined"]);
});
