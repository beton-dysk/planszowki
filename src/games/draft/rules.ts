// Card draft: everybody picks in secret, the picks are revealed together and the hands move on.
import type { Fx, Rules, Seat } from "../../core/types.js";

const COLORS = ["czerwony", "żółty", "niebieski", "biały"];
const CARDS = 32;
const HAND = 6;

interface Data {
  deck: number[];
  /** A card's color is `card % 4`. A picked card stays in the hand until the reveal. */
  hands: number[][];
  /** Secret until everybody has picked. */
  picks: (number | null)[];
  /** Public. */
  taken: number[][];
  /** Finished picking turns, which is also how many times the hands moved. */
  turn: number;
}

interface Move {
  card: number;
  label: string;
}

const round = (players: number) => [
  ...Array.from({ length: players }, (_, seat) => ({ kind: "pick", seat })),
  { kind: "reveal" },
];

/** Points for one collection: 1, 3, 6, ... per color and 5 for every set of all colors. */
export function score(cards: number[]): number {
  const counts = COLORS.map((_, color) => cards.filter((c) => c % COLORS.length === color).length);
  return counts.reduce((sum, n) => sum + (n * (n + 1)) / 2, 5 * Math.min(...counts));
}

/** A hand is known to `seat` when it is its own or it has already passed it on. */
const knows = (turn: number, players: number, seat: Seat, owner: Seat) => (owner - seat + players) % players <= turn;

export const rules: Rules<Data, Move> = {
  meta: {
    id: "draft",
    title: "Bukiety",
    description: "Wybierz w tajemnicy kwiat i podaj resztę dalej. Zbieraj duże grupy jednego koloru i pełne komplety.",
    players: { min: 2, max: 4 },
  },

  setup(players, fx: Fx) {
    const deck = fx.shuffle(Array.from({ length: CARDS }, (_, i) => i));
    const hands = Array.from({ length: players }, () => deck.splice(0, HAND));
    fx.push(...round(players));
    return { deck, hands, picks: Array(players).fill(null), taken: hands.map(() => []), turn: 0 };
  },

  frames: {
    pick: {
      options: (s, f) => s.data.hands[f.seat!]!.map((card) => ({ card, label: `Weź: ${COLORS[card % COLORS.length]}` })),
      apply(s, f, move, fx) {
        const seat = f.seat!;
        s.data.picks[seat] = move.card;
        fx.emit({ type: "move", seat, from: `hand:${seat}`, to: `pick:${seat}` }, { seats: [seat], data: { card: move.card } });
      },
    },
    reveal: {
      run(s, _f, fx) {
        const { hands, picks, taken } = s.data;
        picks.forEach((card, seat) => {
          hands[seat]!.splice(hands[seat]!.indexOf(card!), 1);
          taken[seat]!.push(card!);
          fx.emit({ type: "move", seat, from: `pick:${seat}`, to: `taken:${seat}`, card });
        });
        s.data.picks = picks.map(() => null);
        s.data.hands = hands.map((_, i) => hands[(i + s.players - 1) % s.players]!);
        s.data.turn++;
        s.data.hands.forEach((cards, seat) => {
          const from = (seat + s.players - 1) % s.players;
          // Only the receiver sees what arrives.
          fx.emit({ type: "move", from: `hand:${from}`, to: `hand:${seat}` }, { seats: [seat], data: { cards } });
        });
        if (s.data.turn < HAND) return fx.push(...round(s.players));
        const scores = taken.map(score);
        const best = Math.max(...scores);
        fx.end({ winners: scores.flatMap((n, seat) => (n === best ? [seat] : [])), scores });
      },
    },
  },

  view(s, seat) {
    const { hands, picks, taken, turn } = s.data;
    return {
      hand: hands[seat]!,
      pick: picks[seat]!,
      picked: picks.map((p) => p !== null),
      seen: hands.flatMap((cards, owner) =>
        owner !== seat && knows(turn, s.players, seat, owner) ? [{ seat: owner, cards }] : [],
      ),
      taken,
      result: s.result,
    };
  },

  determinize(s, seat, random) {
    if (s.result) return;
    const { hands, deck, picks, turn } = s.data;
    const hidden = hands.map((_, owner) => !knows(turn, s.players, seat, owner));
    const unseen = random.shuffle([...deck, ...hands.filter((_, i) => hidden[i]).flat()]);
    s.data.hands = hands.map((hand, i) => (hidden[i] ? unseen.splice(0, hand.length) : hand));
    s.data.deck = unseen;
    s.data.picks = picks.map((pick, i) => {
      if (pick === null || i === seat) return pick;
      return s.data.hands[i]![random.int(s.data.hands[i]!.length)]!;
    });
  },

  invariants(s) {
    const { deck, hands, picks, taken } = s.data;
    const all = [...deck, ...hands.flat(), ...taken.flat()].sort((a, b) => a - b);
    if (all.length !== CARDS || all.some((card, i) => card !== i)) return "a card is lost or duplicated";
    if (picks.some((card, seat) => card !== null && !hands[seat]!.includes(card))) return "a pick is not in the hand";
    return null;
  },
};
