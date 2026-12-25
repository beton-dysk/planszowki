import assert from "node:assert/strict";
import { test } from "node:test";
import { checkGame } from "../src/core/check.js";
import { apply, create, determinize, eventsFor, pending } from "../src/core/core.js";
import type { DecisionStep, Fx, Rules, Seat, State } from "../src/core/types.js";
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
const play = example.frames.play as DecisionStep<any, any>;
/** The example game whose `play` also emits something. */
const emitting = (emit: (state: State<any>, seat: Seat, fx: Fx) => void): Partial<Rules> => ({
  frames: {
    ...example.frames,
    play: {
      options: play.options,
      apply(s, f, move, fx) {
        play.apply(s, f, move, fx);
        emit(s, f.seat!, fx);
      },
    },
  },
});

test("a seat gets the secret part of an event only when it is listed", () => {
  const events = [{ event: { type: "draw", seat: 1 }, secret: { seats: [1], data: { card: 7 } } }];
  assert.deepEqual(eventsFor(events, 0), [{ type: "draw", seat: 1 }]);
  assert.deepEqual(eventsFor(events, 1), [{ type: "draw", seat: 1, card: 7 }]);
});

test("only moves report events, and determinize drops them", () => {
  const state = create(example, 2, 1);
  assert.deepEqual(state.events, []);
  apply(example, state, 0);
  assert.equal(state.events.length, 1);
  assert.deepEqual(determinize(example, state, 0, 1).events, []);
});

const broken: [string, Partial<Rules>, RegExp][] = [
  ["hidden hands in a public event", emitting((s, _seat, fx) => fx.emit({ type: "peek", hands: s.data.hands })), /leaks into the events/],
  [
    "a secret sent to the wrong seat",
    emitting((s, seat, fx) =>
      fx.emit({ type: "peek" }, { seats: [(seat + 1) % s.players], data: { hand: s.data.hands[seat] } }),
    ),
    /leaks into the events/,
  ],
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
