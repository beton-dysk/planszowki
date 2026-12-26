// The game log of the canvas table: what every move did, as short Polish words and pieces.
// Pigments are only ever shown as pictures. No drawing and no DOM here, so that it can be
// tested in Node. The events are already filtered for the seat.
import { findCard, inOrder, parseZone, pieces } from "./model.js";

/**
 * The card of an event as the log shows it. A card drawn straight from a deck stays face
 * down, even for the seat that drew it.
 */
function cardOf(event, id, tables) {
  const from = parseZone(event.from);
  if (from.base === "deck") {
    const deck = tables.flatMap((t) => t.rows).find((r) => r.deck?.id === from.index)?.deck;
    return { hidden: true, art: deck?.art, cost: [] };
  }
  const found = id === null || id === undefined ? undefined : tables.map((t) => findCard(t, event, id)).find(Boolean);
  return found ? { ...found, glow: false, cost: [] } : { hidden: true, cost: [] };
}

/** What one seat did in one move, as parts of `{ kind, words, pieces }`. */
function partsOf(events, seat, tables) {
  const cards = [];
  const gained = [];
  const lost = [];
  const card = (kind, words, event, id) => {
    const found = cardOf(event, id, tables);
    cards.push({ kind, words: words(found), pieces: [{ kind: "card", card: found }] });
  };
  for (const event of events) {
    if (event.type !== "move") continue;
    const token = event.token ?? event.good;
    if (token !== undefined) {
      const mine = parseZone(event.from).index === seat;
      (mine ? lost : gained).push({ kind: "token", id: token, count: event.count ?? 1 });
      continue;
    }
    const to = parseZone(event.to).base;
    for (const id of pieces(event)) {
      if (to.startsWith("patron")) {
        card("patron", (c) => (c.title ? `przyjmuje mecenasa: ${c.title}` : "przyjmuje mecenasa"), event, id);
      } else if (to.startsWith("reserve")) {
        card("reserve", (c) => (c.hidden ? "rezerwuje zakrytą kartę" : "rezerwuje kartę"), event, id);
      } else if (to.startsWith("card")) card("buy", () => "kupuje kartę", event, id);
      else card("move", () => "przekłada kartę", event, id);
    }
  }
  const bought = cards.some((p) => p.kind === "buy");
  const symbols = tables[0]?.symbols ?? {};
  for (const list of [gained, lost]) {
    const order = inOrder(symbols, list.map((p) => p.id));
    list.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  }
  const tokens = [];
  if (gained.length) tokens.push({ kind: "take", words: "bierze", pieces: gained });
  if (lost.length) tokens.push({ kind: bought ? "pay" : "discard", words: bought ? "płaci" : "oddaje", pieces: lost });
  const parts = [...cards, ...tokens];
  if (parts.length) return parts;
  const passed = events.some((e) => e.type === "pass");
  return [{ kind: passed ? "pass" : "other", words: passed ? "pasuje" : "wykonuje ruch", pieces: [] }];
}

/**
 * The entries of `moves` (`[{ version, events }]`), oldest first. `tables` are built by
 * model.js, the newest first; cards are looked up in them. Events of nobody, such as a card
 * dealt to the market, are not part of the log.
 */
export function entries(moves, tables) {
  return moves.flatMap(({ version, events }) => {
    const seats = [...new Set(events.flatMap((e) => (e.seat === undefined ? [] : [e.seat])))];
    return seats.map((seat) => ({
      version,
      seat,
      parts: partsOf(
        events.filter((e) => e.seat === seat),
        seat,
        tables,
      ),
    }));
  });
}

/** A long backlog is cut to its newest entries. */
const MAX_RECENT = 12;

/** Parts of one turn that say the same thing, such as two tokens given back, become one. */
function joined(parts) {
  const out = [];
  for (const part of parts) {
    const same = part.pieces.every((p) => p.kind === "token") && out.find((o) => o.kind === part.kind && o.words === part.words);
    if (!same) {
      out.push({ ...part, pieces: [...part.pieces] });
      continue;
    }
    for (const piece of part.pieces) {
      const at = same.pieces.findIndex((p) => p.id === piece.id);
      if (at < 0) same.pieces.push(piece);
      else same.pieces[at] = { ...piece, count: same.pieces[at].count + piece.count };
    }
  }
  return out;
}

/**
 * The entries of the other players since the previous turn of `seat`, oldest first. `deciding`
 * says that the seat is to move: moves it has already made in this turn do not count as the
 * previous one. The moves of one turn are one entry.
 */
export function sinceMyTurn(list, seat, deciding) {
  let end = list.length;
  while (deciding && end > 0 && list[end - 1].seat === seat) end--;
  let start = end;
  while (start > 0 && list[start - 1].seat !== seat) start--;
  const turns = [];
  for (const entry of list.slice(start, end)) {
    const last = turns.at(-1);
    if (last?.seat === entry.seat) turns[turns.length - 1] = { ...last, parts: [...last.parts, ...entry.parts] };
    else turns.push(entry);
  }
  return turns.slice(-MAX_RECENT).map((turn) => ({ ...turn, parts: joined(turn.parts) }));
}

const capital = (words) => `${words[0].toUpperCase()}${words.slice(1)}`;

/** The words of an entry without its pictures; `name(seat)` names a player. */
export const entryText = ({ seat, parts }, name) => `${capital(name(seat))} ${parts.map((p) => p.words).join(", ")}`;
