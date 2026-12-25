import assert from "node:assert/strict";
import { test } from "node:test";
import { checkGame } from "../src/core/check.js";
import { apply, create, pending } from "../src/core/core.js";
import type { Rules } from "../src/core/types.js";
import { discoverGames } from "../src/discover.js";
import { rules as example } from "../src/games/example/rules.js";

const games = await discoverGames();

test("games are discovered", () => {
  assert.ok(games.some((g) => g.meta.id === "example"));
});

for (const game of games) {
  test(`${game.meta.id} passes the checks for every player count`, () => {
    assert.deepEqual(checkGame(game), []);
  });
}

test("core rejects wrong player counts and moves", () => {
  assert.throws(() => create(example, 5, 1), /2-4 players/);
  const state = create(example, 2, 1);
  assert.throws(() => apply(example, state, 99), /illegal/);
  assert.equal(pending(example, state)?.seat, 0);
});

// The harness must catch broken games.
const broken: [string, Partial<Rules>, RegExp][] = [
  ["a leaking view", { view: (s) => s.data }, /leaks into the view/],
  ["unseeded randomness", { setup: (n, fx) => ({ ...example.setup(n, fx), noise: Math.random() }) }, /different state/],
  ["a broken invariant", { invariants: () => "boom" }, /invariant: boom/],
  ["state that is not JSON", { setup: (n, fx) => ({ ...example.setup(n, fx), seen: new Set() }) }, /plain JSON/],
  ["a game that never ends", { frames: { ...example.frames, resolve: { run: (_s, _f, fx) => fx.push({ kind: "resolve" }) } } }, /rule loop/],
];

for (const [name, override, expected] of broken) {
  test(`the checks report ${name}`, () => {
    assert.match(checkGame({ ...example, ...override }, { games: 2 }).join("\n"), expected);
  });
}
