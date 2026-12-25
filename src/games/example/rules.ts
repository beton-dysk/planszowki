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
