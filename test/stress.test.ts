// Rule tests for the games that stress the contract. The generic checks run in harness.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { apply, create, pending } from "../src/core/core.js";
import { rules as coop } from "../src/games/coop/rules.js";
import { rules as draft, score } from "../src/games/draft/rules.js";
import { rules as trade } from "../src/games/trade/rules.js";

test("draft: picks stay secret until everybody has picked, then the hands move on", () => {
  const state = create(draft, 3, 1);
  const hands = state.data.hands.map((h) => [...h]);
  apply(draft, state, 0);
  apply(draft, state, 0);
  assert.deepEqual(state.data.taken, [[], [], []]);
  assert.equal((draft.view(state, 2) as { pick: number | null }).pick, null);
  apply(draft, state, 0);
  assert.deepEqual(state.data.taken, hands.map((h) => [h[0]]));
  assert.deepEqual(state.data.hands, [hands[2], hands[0], hands[1]].map((h) => h!.slice(1)));
  assert.equal(score([0, 4, 1, 2, 3]), 3 + 1 + 1 + 1 + 5);
});

test("trade: others answer out of turn and the offerer chooses the partner", () => {
  const state = create(trade, 3, 1);
  state.data.hands = [[6, 0, 0, 0], [0, 6, 0, 0], [0, 4, 2, 0]];
  state.data.deck = [0, 0, 4, 6];
  const move = (match: (option: { give?: number; want?: number; accept?: boolean; partner?: number }) => boolean) =>
    apply(trade, state, pending(trade, state)!.options.findIndex(match));
  move((o) => o.give === 0 && o.want === 1);
  assert.equal(pending(trade, state)?.seat, 1);
  move((o) => o.accept === true);
  assert.equal(pending(trade, state)?.seat, 2);
  move((o) => o.accept === true);
  assert.equal(pending(trade, state)?.seat, 0);
  move((o) => o.partner === 2);
  // Five of a kind wins at once.
  assert.deepEqual(state.data.hands[0], [5, 1, 0, 0]);
  assert.deepEqual(state.data.hands[2], [1, 3, 2, 0]);
  assert.deepEqual(state.result?.winners, [1]);
});

test("coop: the threat phase follows each turn and everybody wins or loses together", () => {
  const play = (levels: number[], threats: number[]) => {
    const state = create(coop, 2, 1);
    state.data.levels = levels;
    state.data.threats = threats;
    apply(coop, state, 0);
    return state;
  };
  const running = play([2, 2, 2], [0, 1]);
  assert.deepEqual(running.data.hit, [1]);
  assert.equal(pending(coop, running)?.seat, 1);
  assert.deepEqual(play([0, 0, 0], [0]).result?.winners, [0, 1]);
  // The first hand is fixed by the seed, so hit a sector the played card does not protect.
  const other = (create(coop, 2, 1).data.hands[0]![0]! + 1) % 3;
  assert.deepEqual(play([4, 4, 4], [other, other]).result?.winners, []);
});
