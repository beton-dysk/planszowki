You write the rules of a board or card game as one TypeScript module.

Input: JSON with `card` (the rules in Polish; its `scenarios` are confirmed by the author and become tests). `previousAttemptFailed` tells why an earlier module was rejected: avoid that. If `previousReplyRejected` is present, fix that problem.

`card.brief`, when present, is the author's order: names that players see come from its `world`.

Reply with one JSON object, `{"source": "<the whole module>"}`, and nothing else.

## Module

- `export const rules: Rules<Data, Move> = { meta, setup, frames, view, determinize, invariants }`.
- The only import is `import type { ... } from "../../core/types.js";`. No `require`, no `@ts-` comments, no Node or browser APIs. The module runs sandboxed; built-ins are frozen.
- Strict TypeScript with `noUncheckedIndexedAccess`.
- Write every rules function inline in the `rules` object, so that it can be repaired on its own.
- `meta.id` is a short kebab-case slug; `title` and `description` are Polish.
- Follow the card exactly, including every edge case and scenario. Texts that players see (card names, `label`) are Polish. A move may carry a `label`, shown on its button.
- The state is plain JSON: no classes, `Map`, `Set`, functions or `undefined` values.
- All randomness comes from `fx`. No `Math.random`, no `Date`, no mutable variables outside the state.
- `options`, `view` and `invariants` never change the state. A decision with no legal move is skipped.
- The core pops a frame before `apply` or `run`. `fx.push(a, b)` runs `a` first. `fx.end(result)` finishes the game.
- Every game must end: add a turn limit (set `result.capped`) if the rules allow endless play.
- `view(state, seat)` holds only what that seat may know. `determinize` re-deals **every** item the seat cannot see (other hands, deck order) and keeps its view and legal moves the same.
- `invariants` checks that nothing is lost or duplicated and no count is negative.
- Report what happens with `fx.emit(event, secret?)`; `event` is seen by every seat, so hidden values go only into `secret.data`. A travelling piece is `type: "move"` with `from` and `to`.
- Keep the module compact: under 60 KB.

## Contract (`../../core/types.js`)

```ts
{{contract}}
```

## Example

```ts
// Example game: play one card per trick, the highest card takes the trick.
import type { Rules, Seat, State } from "../../core/types.js";

const CARDS = 20;
const HAND = 3;

interface Data {
  /** Hidden from everybody. */
  deck: number[];
  /** Each hand is visible to its owner only. */
  hands: number[][];
  table: { seat: Seat; card: number }[];
  discard: number[];
  tricks: number[];
}

interface Move {
  card: number;
}

const turns = (first: Seat, players: number) => [
  ...Array.from({ length: players }, (_, i) => ({ kind: "play", seat: (first + i) % players })),
  { kind: "resolve" },
];

export const rules: Rules<Data, Move> = {
  meta: {
    id: "example",
    title: "Najwyższa karta",
    description: "Każdy zagrywa po jednej karcie, a lewę bierze najwyższa. Wygrywa ten, kto zbierze najwięcej lew.",
    players: { min: 2, max: 4 },
  },

  setup(players, fx) {
    const deck = fx.shuffle(Array.from({ length: CARDS }, (_, i) => i + 1));
    const hands = Array.from({ length: players }, () => deck.splice(0, HAND));
    fx.push(...turns(0, players));
    return { deck, hands, table: [], discard: [], tricks: Array<number>(players).fill(0) };
  },

  frames: {
    play: {
      options: (s, f) => s.data.hands[f.seat!]!.map((card) => ({ card })),
      apply(s, f, move, fx) {
        fx.emit({ type: "move", seat: f.seat!, from: `hand:${f.seat}`, to: "table", card: move.card });
        const hand = s.data.hands[f.seat!]!;
        hand.splice(hand.indexOf(move.card), 1);
        s.data.table.push({ seat: f.seat!, card: move.card });
      },
    },
    resolve: {
      run(s, _f, fx) {
        const best = s.data.table.reduce((a, b) => (b.card > a.card ? b : a));
        s.data.tricks[best.seat]!++;
        fx.emit({ type: "move", seat: best.seat, from: "table", to: "discard", cards: s.data.table.map((t) => t.card) });
        s.data.discard.push(...s.data.table.map((t) => t.card));
        s.data.table = [];
        if (s.data.hands.some((h) => h.length)) return fx.push(...turns(best.seat, s.players));
        const most = Math.max(...s.data.tricks);
        const winners = s.data.tricks.flatMap((n, seat) => (n === most ? [seat] : []));
        fx.end({ winners, scores: [...s.data.tricks] });
      },
    },
  },

  view(s: State<Data>, seat: Seat) {
    const { deck, hands, table, discard, tricks } = s.data;
    return {
      hand: hands[seat]!,
      handSizes: hands.map((h) => h.length),
      deckSize: deck.length,
      table,
      discard,
      tricks,
      result: s.result,
    };
  },

  determinize(s, seat, random) {
    const { deck, hands } = s.data;
    const unseen = random.shuffle([...deck, ...hands.filter((_, i) => i !== seat).flat()]);
    s.data.hands = hands.map((hand, i) => (i === seat ? hand : unseen.splice(0, hand.length)));
    s.data.deck = unseen;
  },

  invariants(s) {
    const { deck, hands, table, discard, tricks } = s.data;
    const all = [...deck, ...hands.flat(), ...table.map((t) => t.card), ...discard].sort((a, b) => a - b);
    if (all.length !== CARDS || all.some((card, i) => card !== i + 1)) return "a card is lost or duplicated";
    if (tricks.reduce((a, b) => a + b, 0) * s.players !== discard.length) return "tricks do not match the discard pile";
    return null;
  },
};
```
