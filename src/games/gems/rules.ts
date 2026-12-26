// Stained-glass guild: collect pigments, buy windows that give permanent discounts,
// attract patrons. An engine-building token game with its own theme and card data.
import { csvNumber, parseCsv, type CsvRow } from "../../core/csv.js";
import type { Fx, Result, Rules, Seat, State } from "../../core/types.js";
import cardsCsv from "./cards.csv.js";
import patronsCsv from "./patrons.csv.js";

export const COLORS = ["cinnabar", "lapis", "malachite", "ochre", "soot"] as const;
export type Color = (typeof COLORS)[number];
export type Token = Color | "gold";
const TOKENS: readonly Token[] = [...COLORS, "gold"];

export const NAMES: Record<Token, string> = {
  cinnabar: "cynober",
  lapis: "lazuryt",
  malachite: "malachit",
  ochre: "ochra",
  soot: "sadza",
  gold: "płynne złoto",
};

export const WIN_SCORE = 15;
export const TOKEN_LIMIT = 10;
const RESERVE_LIMIT = 3;
const MARKET_SIZE = 4;
const MAX_TURNS = 400;
const GOLD = 5;
/** Tokens of each colour in the bank, by player count. */
const SUPPLY: Record<number, number> = { 2: 4, 3: 5, 4: 7 };

export interface Card {
  tier: number;
  /** Permanent discount the window gives. */
  bonus: Color;
  points: number;
  cost: Partial<Record<Color, number>>;
}

export interface Patron {
  name: string;
  points: number;
  need: Partial<Record<Color, number>>;
}

// The card set is in cards.csv and patrons.csv, see docs/card-data.md. A card's id is its row order.
const TIERS = 3;
const COLUMNS = COLORS.map((c) => NAMES[c]);

function csvCost(line: CsvRow): Partial<Record<Color, number>> {
  const cost: Partial<Record<Color, number>> = {};
  for (const color of COLORS) {
    const n = csvNumber(line, NAMES[color], 0);
    if (n) cost[color] = n;
  }
  return cost;
}

export function parseCards(text: string): Card[] {
  return parseCsv(text, ["numer", "poziom", "kolor", "punkty", ...COLUMNS]).map((line) => {
    const { row, cells } = line;
    const tier = csvNumber(line, "poziom") - 1;
    if (tier < 0 || tier >= TIERS) throw new Error(`row ${row}: "poziom" must be 1 to ${TIERS}`);
    const bonus = COLORS.find((c) => NAMES[c] === cells.kolor);
    if (!bonus) throw new Error(`row ${row}: unknown colour "${cells.kolor}"`);
    return { tier, bonus, points: csvNumber(line, "punkty"), cost: csvCost(line) };
  });
}

export function parsePatrons(text: string): Patron[] {
  const lines = parseCsv(text, ["numer", "nazwa", "punkty", ...COLUMNS]);
  // One more than the players are on the table.
  if (lines.length < 5) throw new Error(`row ${lines.at(-1)!.row}: at least 5 patrons are needed`);
  return lines.map((line) => {
    const name = line.cells.nazwa!;
    if (!name) throw new Error(`row ${line.row}: "nazwa" is empty`);
    return { name, points: csvNumber(line, "punkty"), need: csvCost(line) };
  });
}

export const CARDS: readonly Card[] = parseCards(cardsCsv);
export const PATRONS: readonly Patron[] = parsePatrons(patronsCsv);

export interface Player {
  tokens: Record<Token, number>;
  cards: number[];
  /** A card taken blind from a deck is secret. */
  reserved: { id: number; secret: boolean }[];
  patrons: number[];
}

export interface Data {
  players: Player[];
  bank: Record<Token, number>;
  /** Face-down decks, one per tier; the order is hidden. */
  decks: number[][];
  market: number[][];
  patrons: number[];
  turns: number;
}

export type Move = { label: string } & (
  | { type: "take"; colors: Color[] }
  | { type: "takeTwo"; color: Color }
  | { type: "buy"; card: number }
  | { type: "reserve"; card: number }
  | { type: "reserveBlind"; tier: number }
  | { type: "discard"; token: Token }
  | { type: "patron"; patron: number }
  | { type: "pass" }
);

const emptyTokens = (): Record<Token, number> => ({ cinnabar: 0, lapis: 0, malachite: 0, ochre: 0, soot: 0, gold: 0 });
const held = (p: Player): number => TOKENS.reduce((sum, t) => sum + p.tokens[t], 0);
const discount = (p: Player, color: Color): number => p.cards.filter((id) => CARDS[id]!.bonus === color).length;

export function score(p: Player): number {
  return p.cards.reduce((sum, id) => sum + CARDS[id]!.points, 0) + p.patrons.reduce((sum, i) => sum + PATRONS[i]!.points, 0);
}

/** Tokens the player would spend on a card, gold covering what is missing; null if unaffordable. */
export function payment(p: Player, card: number): Record<Token, number> | null {
  const pay = emptyTokens();
  for (const color of COLORS) {
    const due = Math.max(0, (CARDS[card]!.cost[color] ?? 0) - discount(p, color));
    pay[color] = Math.min(due, p.tokens[color]);
    pay.gold += due - pay[color];
  }
  return pay.gold > p.tokens.gold ? null : pay;
}

const combinations = <T>(items: T[], size: number): T[][] =>
  size === 0
    ? [[]]
    : items.length < size
      ? []
      : [...combinations(items.slice(1), size - 1).map((rest) => [items[0]!, ...rest]), ...combinations(items.slice(1), size)];

function describe(card: number): string {
  const { tier, bonus, points, cost } = CARDS[card]!;
  const price = COLORS.filter((c) => cost[c]).map((c) => `${cost[c]}× ${NAMES[c]}`);
  return `witraż poziomu ${tier + 1} (zniżka: ${NAMES[bonus]}, punkty: ${points}, koszt: ${price.join(", ")})`;
}

/** Moves tokens from the bank to the seat; a negative amount gives them back. */
function transfer(data: Data, seat: Seat, token: Token, amount: number, fx: Fx): void {
  if (!amount) return;
  data.bank[token] -= amount;
  data.players[seat]!.tokens[token] += amount;
  const mine = `tokens:${seat}`;
  const [from, to] = amount > 0 ? ["bank", mine] : [mine, "bank"];
  fx.emit({ type: "move", seat, from, to, token, count: Math.abs(amount) });
}

/** Takes a card off the market and deals a new one in its place. False if it was not there. */
function takeFromMarket(data: Data, seat: Seat, card: number, to: string, fx: Fx): boolean {
  const tier = CARDS[card]!.tier;
  const row = data.market[tier]!;
  const i = row.indexOf(card);
  if (i < 0) return false;
  fx.emit({ type: "move", seat, from: `market:${tier}`, to, card });
  const next = data.decks[tier]!.pop();
  if (next === undefined) row.splice(i, 1);
  else {
    row[i] = next;
    fx.emit({ type: "move", from: `deck:${tier}`, to: `market:${tier}`, card: next });
  }
  return true;
}

function reserve(data: Data, seat: Seat, card: number, secret: boolean, fx: Fx): void {
  data.players[seat]!.reserved.push({ id: card, secret });
  if (data.bank.gold) transfer(data, seat, "gold", 1, fx);
}

function turnOptions(data: Data, p: Player): Move[] {
  const moves: Move[] = [];
  const available = COLORS.filter((c) => data.bank[c] > 0);
  for (const colors of combinations(available, Math.min(3, available.length))) {
    if (colors.length) moves.push({ type: "take", colors, label: `Weź: ${colors.map((c) => NAMES[c]).join(", ")}` });
  }
  for (const color of COLORS) {
    if (data.bank[color] >= 4) moves.push({ type: "takeTwo", color, label: `Weź 2× ${NAMES[color]}` });
  }
  const canReserve = p.reserved.length < RESERVE_LIMIT;
  for (const card of data.market.flat()) {
    if (payment(p, card)) moves.push({ type: "buy", card, label: `Kup: ${describe(card)}` });
    if (canReserve) moves.push({ type: "reserve", card, label: `Zarezerwuj: ${describe(card)}` });
  }
  data.decks.forEach((deck, tier) => {
    if (canReserve && deck.length) moves.push({ type: "reserveBlind", tier, label: `Zarezerwuj w ciemno z talii poziomu ${tier + 1}` });
  });
  for (const { id } of p.reserved) {
    if (payment(p, id)) moves.push({ type: "buy", card: id, label: `Kup z rezerwy: ${describe(id)}` });
  }
  if (!moves.length) moves.push({ type: "pass", label: "Pasuj" });
  return moves;
}

/** Most points wins; a tie goes to whoever bought fewer windows. */
function finalResult(players: Player[], capped: boolean): Result {
  const scores = players.map(score);
  const rank = players.map((p, i) => scores[i]! * 1000 - p.cards.length);
  const best = Math.max(...rank);
  const winners = rank.flatMap((r, seat) => (r === best ? [seat] : []));
  return capped ? { winners, scores, capped } : { winners, scores };
}

const playerAt = (s: State<Data>, seat: Seat): Player => s.data.players[seat]!;

export const rules: Rules<Data, Move> = {
  meta: {
    id: "gems",
    title: "Cech Witrażystów",
    description:
      "Zbieraj pigmenty, kupuj witraże dające stałe zniżki i zdobywaj przychylność mecenasów. Gra do 15 punktów.",
    players: { min: 2, max: 4 },
  },

  setup(players, fx: Fx) {
    const supply = SUPPLY[players]!;
    const decks = Array.from({ length: TIERS }, (_, tier) => fx.shuffle(CARDS.flatMap((c, id) => (c.tier === tier ? [id] : []))));
    const market = decks.map((deck) => deck.splice(0, MARKET_SIZE));
    const patrons = fx.shuffle(PATRONS.map((_, i) => i)).slice(0, players + 1);
    fx.push({ kind: "turn", seat: 0 });
    return {
      players: Array.from({ length: players }, () => ({ tokens: emptyTokens(), cards: [], reserved: [], patrons: [] })),
      bank: { cinnabar: supply, lapis: supply, malachite: supply, ochre: supply, soot: supply, gold: GOLD },
      decks,
      market,
      patrons,
      turns: 0,
    };
  },

  frames: {
    turn: {
      options: (s, f) => turnOptions(s.data, playerAt(s, f.seat!)),
      apply(s, f, move, fx) {
        const data = s.data;
        const seat = f.seat!;
        const p = playerAt(s, seat);
        if (move.type === "take") move.colors.forEach((c) => transfer(data, seat, c, 1, fx));
        if (move.type === "takeTwo") transfer(data, seat, move.color, 2, fx);
        if (move.type === "buy") {
          const pay = payment(p, move.card)!;
          for (const token of TOKENS) transfer(data, seat, token, -pay[token], fx);
          if (!takeFromMarket(data, seat, move.card, `cards:${seat}`, fx)) {
            p.reserved = p.reserved.filter((r) => r.id !== move.card);
            fx.emit({ type: "move", seat, from: `reserve:${seat}`, to: `cards:${seat}`, card: move.card });
          }
          p.cards.push(move.card);
        }
        if (move.type === "reserve") {
          takeFromMarket(data, seat, move.card, `reserve:${seat}`, fx);
          reserve(data, seat, move.card, false, fx);
        }
        if (move.type === "reserveBlind") {
          const card = data.decks[move.tier]!.pop()!;
          const event = { type: "move", seat, from: `deck:${move.tier}`, to: `reserve:${seat}` };
          fx.emit(event, { seats: [seat], data: { card } });
          reserve(data, seat, card, true, fx);
        }
        if (move.type === "pass") fx.emit({ type: "pass", seat });
        fx.push({ kind: "discard", seat }, { kind: "patron", seat }, { kind: "next", seat });
      },
    },
    discard: {
      options(s, f) {
        const p = playerAt(s, f.seat!);
        if (held(p) <= TOKEN_LIMIT) return [];
        return TOKENS.filter((t) => p.tokens[t] > 0).map((token) => ({ type: "discard", token, label: `Odrzuć: ${NAMES[token]}` }));
      },
      apply(s, f, move, fx) {
        if (move.type !== "discard") return;
        transfer(s.data, f.seat!, move.token, -1, fx);
        fx.push({ kind: "discard", seat: f.seat! });
      },
    },
    // At most one patron per turn; the player picks when several are satisfied.
    patron: {
      options(s, f) {
        const p = playerAt(s, f.seat!);
        return s.data.patrons
          .filter((i) => COLORS.every((c) => discount(p, c) >= (PATRONS[i]!.need[c] ?? 0)))
          .map((patron) => ({ type: "patron", patron, label: `Przyjmij mecenasa: ${PATRONS[patron]!.name}` }));
      },
      apply(s, f, move, fx) {
        if (move.type !== "patron") return;
        fx.emit({ type: "move", seat: f.seat!, from: "patrons", to: `patrons:${f.seat}`, patron: move.patron });
        s.data.patrons.splice(s.data.patrons.indexOf(move.patron), 1);
        playerAt(s, f.seat!).patrons.push(move.patron);
      },
    },
    next: {
      run(s, f, fx) {
        const seat = f.seat!;
        s.data.turns++;
        const capped = s.data.turns >= MAX_TURNS;
        // The round is played out, so everybody gets the same number of turns.
        const reached = seat === s.players - 1 && s.data.players.some((p) => score(p) >= WIN_SCORE);
        if (reached || capped) fx.end(finalResult(s.data.players, capped && !reached));
        else fx.push({ kind: "turn", seat: (seat + 1) % s.players });
      },
    },
  },

  view(s, seat) {
    const { players, bank, decks, market, patrons } = s.data;
    const card = (id: number) => ({ id, ...CARDS[id]! });
    const patron = (id: number) => ({ id, ...PATRONS[id]! });
    return {
      names: NAMES,
      bank,
      market: market.map((row) => row.map(card)),
      deckSizes: decks.map((d) => d.length),
      patrons: patrons.map(patron),
      players: players.map((p, i) => ({
        tokens: p.tokens,
        cards: p.cards.map(card),
        patrons: p.patrons.map(patron),
        score: score(p),
        // The back of a secret card still shows its tier.
        reserved: p.reserved.map((r) => (i === seat || !r.secret ? card(r.id) : { id: null, tier: CARDS[r.id]!.tier })),
      })),
      result: s.result,
    };
  },

  determinize(s, seat, random) {
    const { players, decks } = s.data;
    decks.forEach((deck, tier) => {
      const unknown = players.flatMap((p, i) => (i === seat ? [] : p.reserved.filter((r) => r.secret && CARDS[r.id]!.tier === tier)));
      const pool = random.shuffle([...deck, ...unknown.map((r) => r.id)]);
      for (const r of unknown) r.id = pool.pop()!;
      decks[tier] = pool;
    });
  },

  invariants(s) {
    const { players, bank, decks, market, patrons } = s.data;
    for (const token of TOKENS) {
      const total = players.reduce((sum, p) => sum + p.tokens[token], bank[token]);
      if (total !== (token === "gold" ? GOLD : SUPPLY[s.players])) return `${token} tokens are lost or duplicated`;
      if (bank[token] < 0 || players.some((p) => p.tokens[token] < 0)) return `negative ${token} tokens`;
    }
    const cards = [...decks.flat(), ...market.flat(), ...players.flatMap((p) => [...p.cards, ...p.reserved.map((r) => r.id)])];
    if (cards.length !== CARDS.length || new Set(cards).size !== CARDS.length) return "a card is lost or duplicated";
    const guests = [...patrons, ...players.flatMap((p) => p.patrons)];
    if (guests.length !== s.players + 1 || new Set(guests).size !== guests.length) return "a patron is lost or duplicated";
    if (players.some((p) => p.reserved.length > RESERVE_LIMIT)) return "too many reserved cards";
    return null;
  },
};
