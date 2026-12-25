// Trading: the active player offers one good for another, the others answer out of turn.
import type { Rules, Seat } from "../../core/types.js";

const GOODS = ["zboże", "drewno", "wełna", "glina"];
const PER_GOOD = 6;
const HAND = 6;
const TARGET = 5;
const TURNS_EACH = 4;

interface Data {
  /** Counts per good, hidden from everybody. */
  deck: number[];
  /** Counts per good, visible to the owner only. */
  hands: number[][];
  /** Public: goods each player has provably got, from offers, acceptances and trades. */
  known: number[][];
  offer: { seat: Seat; give: number; want: number; accepted: Seat[] } | null;
  turn: number;
}

type Move = { label: string; give?: number; want?: number; accept?: boolean; partner?: Seat };

const turn = (seat: Seat) => [{ kind: "offer", seat }, { kind: "finish" }];
const total = (counts: number[]) => counts.reduce((a, b) => a + b, 0);
const prove = (known: number[], good: number) => (known[good] = Math.max(known[good]!, 1));

export const rules: Rules<Data, Move> = {
  meta: {
    id: "trade",
    title: "Targowisko",
    description: "Proponuj wymiany towarów i odpowiadaj na oferty innych. Zbierz pięć sztuk jednego towaru.",
    players: { min: 2, max: 4 },
  },

  setup(players, fx) {
    const pile = fx.shuffle(GOODS.flatMap((_, good) => Array<number>(PER_GOOD).fill(good)));
    const count = (cards: number[]) => GOODS.map((_, good) => cards.filter((c) => c === good).length);
    const hands = Array.from({ length: players }, () => count(pile.splice(0, HAND)));
    fx.push(...turn(0));
    return { deck: count(pile), hands, known: hands.map(() => GOODS.map(() => 0)), offer: null, turn: 0 };
  },

  frames: {
    offer: {
      options: (s, f) => [
        { label: "Spasuj" },
        ...s.data.hands[f.seat!]!.flatMap((held, give) =>
          GOODS.flatMap((name, want) =>
            held && want !== give ? [{ label: `Oddam ${GOODS[give]} za ${name}`, give, want }] : [],
          ),
        ),
      ],
      apply(s, f, { give, want }, fx) {
        const seat = f.seat!;
        if (give === undefined || want === undefined) return fx.emit({ type: "pass", seat });
        fx.emit({ type: "offer", seat, give, want });
        s.data.offer = { seat, give, want, accepted: [] };
        prove(s.data.known[seat]!, give);
        const others = Array.from({ length: s.players - 1 }, (_, i) => (seat + i + 1) % s.players);
        fx.push(...others.map((other) => ({ kind: "answer", seat: other })), { kind: "choose", seat });
      },
    },
    answer: {
      // Always a decision, even without the good: skipping it would reveal the hand.
      options: (s, f) => [
        { label: "Odmów", accept: false },
        ...(s.data.hands[f.seat!]![s.data.offer!.want] ? [{ label: "Przyjmij ofertę", accept: true }] : []),
      ],
      apply(s, f, move, fx) {
        fx.emit({ type: "answer", seat: f.seat!, accept: !!move.accept });
        if (!move.accept) return;
        s.data.offer!.accepted.push(f.seat!);
        prove(s.data.known[f.seat!]!, s.data.offer!.want);
      },
    },
    choose: {
      options: (s) =>
        s.data.offer!.accepted.length
          ? [
              { label: "Wycofaj ofertę" },
              ...s.data.offer!.accepted.map((partner) => ({ label: `Wymień z graczem ${partner + 1}`, partner })),
            ]
          : [],
      apply(s, f, { partner }, fx) {
        if (partner === undefined) return fx.emit({ type: "withdraw", seat: f.seat! });
        const { give, want } = s.data.offer!;
        const [mine, theirs] = [`hand:${f.seat}`, `hand:${partner}`];
        fx.emit({ type: "move", seat: f.seat!, from: mine, to: theirs, good: give });
        fx.emit({ type: "move", seat: partner, from: theirs, to: mine, good: want });
        for (const table of [s.data.hands, s.data.known]) {
          const mine = table[f.seat!]!;
          const theirs = table[partner]!;
          mine[give]!--;
          theirs[give]!++;
          theirs[want]!--;
          mine[want]!++;
        }
      },
    },
    finish: {
      run(s, _f, fx) {
        s.data.offer = null;
        s.data.turn++;
        const scores = s.data.hands.map((hand) => Math.max(...hand));
        const best = Math.max(...scores);
        if (best >= TARGET || s.data.turn >= TURNS_EACH * s.players) {
          return fx.end({ winners: scores.flatMap((n, seat) => (n === best ? [seat] : [])), scores });
        }
        fx.push(...turn(s.data.turn % s.players));
      },
    },
  },

  view(s, seat) {
    const { hands, known, offer } = s.data;
    return { goods: GOODS, hand: hands[seat]!, known, offer, hands: s.result ? hands : null, result: s.result };
  },

  determinize(s, seat, random) {
    if (s.result) return;
    const { deck, hands, known } = s.data;
    const free = hands.map((hand, i) => (i === seat ? hand : hand.map((n, good) => n - known[i]![good]!)));
    const pool = random.shuffle(
      GOODS.flatMap((_, good) => {
        const unseen = deck[good]! + free.reduce((sum, counts, i) => sum + (i === seat ? 0 : counts[good]!), 0);
        return Array<number>(unseen).fill(good);
      }),
    );
    s.data.hands = hands.map((hand, i) => {
      if (i === seat) return hand;
      const next = [...known[i]!];
      for (const good of pool.splice(0, total(free[i]!))) next[good]!++;
      return next;
    });
    s.data.deck = GOODS.map((_, good) => pool.filter((c) => c === good).length);
  },

  invariants(s) {
    const { deck, hands, known } = s.data;
    if (GOODS.some((_, g) => deck[g]! + hands.reduce((sum, h) => sum + h[g]!, 0) !== PER_GOOD)) return "a good is lost";
    if (hands.some((hand) => total(hand) !== HAND)) return "a hand changed size";
    if (hands.some((hand, i) => hand.some((n, g) => n < 0 || n < known[i]![g]!))) return "public knowledge is wrong";
    return null;
  },
};
