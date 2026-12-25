import assert from "node:assert/strict";
import { test } from "node:test";
import { apply, create, pending } from "../src/core/core.js";
import type { State } from "../src/core/types.js";
import { CARDS, COLORS, PATRONS, payment, rules, score } from "../src/games/gems/rules.js";
import type { Data, Move, Token } from "../src/games/gems/rules.js";

function give(s: State<Data>, seat: number, token: Token, amount: number): void {
  s.data.bank[token] -= amount;
  s.data.players[seat]!.tokens[token] += amount;
}

/** Moves a card from its deck or the market to a player or back onto the market. */
function pull(s: State<Data>, card: number): void {
  for (const row of [...s.data.decks, ...s.data.market]) {
    const i = row.indexOf(card);
    if (i >= 0) row.splice(i, 1);
  }
}

function own(s: State<Data>, seat: number, cards: number[]): void {
  for (const card of cards) {
    pull(s, card);
    s.data.players[seat]!.cards.push(card);
  }
}

function offer(s: State<Data>, card: number): void {
  pull(s, card);
  s.data.market[CARDS[card]!.tier]!.push(card);
}

function play(s: State<Data>, wanted: (move: Move) => boolean): void {
  const index = pending(rules, s)!.options.findIndex(wanted);
  assert.ok(index >= 0, "the wanted move is not offered");
  apply(rules, s, index);
  assert.equal(rules.invariants(s), null);
}

const cardsOf = (bonus: string, count: number) => CARDS.flatMap((c, id) => (c.bonus === bonus ? [id] : [])).slice(0, count);

test("gold covers missing pigments and returns to the bank", () => {
  const s = create(rules, 2, 1);
  const card = CARDS.findIndex((c) => c.tier === 0 && c.cost.lapis === 1 && c.cost.malachite === 1 && c.cost.ochre === 1);
  offer(s, card);
  give(s, 0, "lapis", 1);
  give(s, 0, "gold", 1);
  assert.equal(payment(s.data.players[0]!, card), null, "one gold cannot cover two missing pigments");
  give(s, 0, "gold", 1);
  play(s, (m) => m.type === "buy" && m.card === card);
  assert.deepEqual(s.data.players[0]!.cards, [card]);
  assert.ok(Object.values(s.data.players[0]!.tokens).every((n) => n === 0));
  assert.equal(s.data.bank.gold, 5);
});

test("owned windows discount the price", () => {
  const s = create(rules, 2, 1);
  const card = CARDS.findIndex((c) => c.cost.ochre === 3 && c.tier === 0);
  own(s, 0, cardsOf("ochre", 2));
  give(s, 0, "ochre", 3);
  assert.equal(payment(s.data.players[0]!, card)!.ochre, 1);
});

test("a player over ten tokens discards down to the limit before the turn ends", () => {
  const s = create(rules, 4, 1);
  for (const color of COLORS) give(s, 0, color, 2);
  play(s, (m) => m.type === "take");
  for (const left of [3, 2, 1]) {
    assert.deepEqual([pending(rules, s)!.seat, pending(rules, s)!.kind], [0, "discard"], `${left} to discard`);
    play(s, () => true);
  }
  assert.deepEqual([pending(rules, s)!.seat, pending(rules, s)!.kind], [1, "turn"]);
  assert.equal(Object.values(s.data.players[0]!.tokens).reduce((a, b) => a + b), 10);
});

test("a patron arrives once the windows satisfy the need, one per turn", () => {
  const s = create(rules, 2, 1);
  s.data.patrons = [0, 1, 2];
  for (const color of COLORS) own(s, 0, cardsOf(color, 4));
  play(s, (m) => m.type === "take");
  assert.equal(pending(rules, s)!.kind, "patron");
  assert.equal(pending(rules, s)!.options.length, 3);
  const before = score(s.data.players[0]!);
  play(s, (m) => m.type === "patron" && m.patron === 1);
  assert.equal(score(s.data.players[0]!), before + PATRONS[1]!.points);
  assert.deepEqual(s.data.patrons, [0, 2]);
});

/** Five different windows of five points each, so no patron is satisfied. */
const fivePointers = CARDS.flatMap((c, id) => (c.points === 5 ? [id] : []));

test("the game ends after the round in which somebody reaches 15 points", () => {
  const s = create(rules, 2, 1);
  own(s, 0, fivePointers.slice(0, 3));
  play(s, (m) => m.type === "take");
  assert.equal(s.result, null, "the second player still has a turn");
  play(s, (m) => m.type === "take");
  assert.deepEqual(s.result, { winners: [0], scores: [15, 0] });
  assert.equal(pending(rules, s), null);
});

test("a tie on points goes to the player with fewer windows", () => {
  const s = create(rules, 2, 1);
  const worth = (points: number) => CARDS.flatMap((c, id) => (c.points === points ? [id] : []));
  own(s, 0, [...fivePointers.slice(0, 3), ...worth(0).slice(0, 2)]); // 15 points, 5 windows
  own(s, 1, [...fivePointers.slice(3, 5), worth(4)[0]!, worth(1)[0]!]); // 15 points, 4 windows
  play(s, (m) => m.type === "take");
  play(s, (m) => m.type === "take");
  assert.deepEqual(s.result, { winners: [1], scores: [15, 15] });
});
