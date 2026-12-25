// Co-op: everybody holds back the flood together, and an automatic threat phase follows each turn.
import type { Rules, Seat } from "../../core/types.js";

const SECTORS = ["port", "rynek", "młyn"];
const SUPPLIES = 30;
const THREATS = 18;
const HAND = 3;
const START = 2;
const FLOOD = 5;

interface Data {
  /** Water level per sector. */
  levels: number[];
  /** Sector of each card is `card % 3`; every fifth card is worth 2. Hidden from everybody. */
  deck: number[];
  discard: number[];
  /** Each hand is visible to its owner only. */
  hands: number[][];
  /** Sectors still to be hit, in hidden order. */
  threats: number[];
  hit: number[];
}

interface Move {
  card: number;
  label: string;
}

const sector = (card: number) => card % SECTORS.length;
export const power = (card: number) => (card % 5 === 0 ? 2 : 1);
const turn = (seat: Seat) => [{ kind: "play", seat }, { kind: "threat", data: seat }];

export const rules: Rules<Data, Move> = {
  meta: {
    id: "coop",
    title: "Powódź",
    description: "Wspólnie bronicie miasta przed wodą. Przetrwajcie wszystkie fale, zanim któraś dzielnica zatonie.",
    players: { min: 2, max: 4 },
  },

  setup(players, fx) {
    const deck = fx.shuffle(Array.from({ length: SUPPLIES }, (_, i) => i));
    const hands = Array.from({ length: players }, () => deck.splice(0, HAND));
    const threats = fx.shuffle(Array.from({ length: THREATS }, (_, i) => sector(i)));
    fx.push(...turn(0));
    return { levels: SECTORS.map(() => START), deck, discard: [], hands, threats, hit: [] };
  },

  frames: {
    play: {
      options: (s, f) =>
        s.data.hands[f.seat!]!.map((card) => ({
          card,
          label: `Umocnij: ${SECTORS[sector(card)]} (${power(card)})`,
        })),
      apply(s, f, { card }, fx) {
        const { levels, discard, hands } = s.data;
        const hand = hands[f.seat!]!;
        hand.splice(hand.indexOf(card), 1);
        discard.push(card);
        fx.emit({ type: "move", seat: f.seat!, from: `hand:${f.seat}`, to: "discard", card });
        levels[sector(card)] = Math.max(0, levels[sector(card)]! - power(card));
        if (!s.data.deck.length) {
          s.data.deck = fx.shuffle(discard);
          s.data.discard = [];
          fx.emit({ type: "move", from: "discard", to: "deck" });
        }
        const drawn = s.data.deck.pop()!;
        hand.push(drawn);
        fx.emit({ type: "move", seat: f.seat!, from: "deck", to: `hand:${f.seat}` }, { seats: [f.seat!], data: { card: drawn } });
      },
    },
    threat: {
      run(s, f, fx) {
        const target = s.data.threats.pop()!;
        s.data.hit.push(target);
        fx.emit({ type: "wave", sector: target });
        if (++s.data.levels[target]! >= FLOOD) return fx.end({ winners: [] });
        if (!s.data.threats.length) return fx.end({ winners: s.data.hands.map((_, seat) => seat) });
        fx.push(...turn(((f.data as Seat) + 1) % s.players));
      },
    },
  },

  view(s, seat) {
    const { levels, hands, discard, hit, threats } = s.data;
    return {
      sectors: SECTORS,
      levels,
      hand: hands[seat]!,
      handSizes: hands.map((h) => h.length),
      discard,
      hit,
      wavesLeft: threats.length,
      result: s.result,
    };
  },

  determinize(s, seat, random) {
    const { deck, hands } = s.data;
    random.shuffle(s.data.threats);
    const unseen = random.shuffle([...deck, ...hands.filter((_, i) => i !== seat).flat()]);
    s.data.hands = hands.map((hand, i) => (i === seat ? hand : unseen.splice(0, hand.length)));
    s.data.deck = unseen;
  },

  invariants(s) {
    const { deck, discard, hands, threats, hit, levels } = s.data;
    const all = [...deck, ...discard, ...hands.flat()].sort((a, b) => a - b);
    if (all.length !== SUPPLIES || all.some((card, i) => card !== i)) return "a card is lost or duplicated";
    const waves = [...threats, ...hit];
    if (SECTORS.some((_, i) => waves.filter((w) => w === i).length !== THREATS / SECTORS.length)) return "a wave is lost";
    if (levels.some((level) => level < 0 || level > FLOOD)) return "water level out of range";
    return null;
  },
};
