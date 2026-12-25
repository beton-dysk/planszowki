// What the canvas table shows, worked out from the presentation file and one seat view.
// No drawing and no DOM here, so that it can be tested in Node.
import { matching } from "../render.js";

const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const own = (object, key) => (isObject(object) && Object.hasOwn(object, key) ? object[key] : undefined);

/** "tokens:1" is the zone "tokens" of player 1 (or row 1 of a shared zone). */
export function parseZone(name) {
  const [base, index] = String(name).split(":");
  return { base, index: index === undefined ? undefined : Number(index) };
}

/** Events often name a zone slightly differently, e.g. "reserve" and "reserved". */
export const sameZone = (key, base) => key === base || key === `${base}d` || key === `${base}s`;

/** The short text for a button: "Kup: witraż …" gives "Kup", long texts keep their first word. */
export function verb(option) {
  const label = own(option, "label");
  if (typeof label !== "string") return "Zatwierdź";
  const head = label.split(":")[0].trim();
  return head.length <= 24 ? head : head.split(" ")[0];
}

/** One card of the view as the table shows it. `words` is its accessible description. */
function cardModel(data, styleName, { presentation, zone, moves = [], options }) {
  const { symbols, cards } = presentation;
  const style = cards[styleName];
  const nameOf = (id) => own(symbols, id)?.name ?? String(id);
  const rawLevel = style.level && own(data, style.level.key);
  const level = style.level && Number.isInteger(rawLevel) ? rawLevel + (style.level.base ?? 0) : undefined;
  const id = own(data, style.id);
  const base = { style: styleName, zone, id, level, moves, glow: false, cost: [] };
  if (!isObject(data) || id === null) {
    const levelText = level === undefined ? "" : `${style.level.name} ${level}`;
    return {
      ...base,
      hidden: true,
      art: style.art && level !== undefined ? `${style.art}-back-${level}` : undefined,
      label: `zakryta karta ${levelText}`.trim(),
    };
  }
  const title = style.title ? own(data, style.title) : undefined;
  const accent = style.accent ? own(data, style.accent) : undefined;
  const points = style.points ? own(data, style.points) : undefined;
  const cost = style.cost ? own(data, style.cost) : undefined;
  const amounts = isObject(cost) ? Object.entries(cost).filter(([, n]) => n) : [];
  // A card whose colour or level is unknown has no picture to match.
  const unknown = (style.accent && !own(symbols, accent)) || (style.level && level === undefined);
  const art =
    style.art && !unknown
      ? [style.art, style.accent ? accent : undefined, level].filter((p) => p !== undefined).join("-")
      : undefined;
  const words = [
    title,
    level === undefined ? undefined : `${style.level.name} ${level}`,
    accent === undefined ? undefined : `zniżka: ${nameOf(accent)}`,
    points === undefined ? undefined : `punkty: ${points}`,
    amounts.length ? `koszt: ${amounts.map(([sym, n]) => `${n}× ${nameOf(sym)}`).join(", ")}` : undefined,
  ];
  const glowTypes = zone.click?.glow;
  return {
    ...base,
    zone: zone.name,
    title,
    accent,
    points,
    cost: amounts,
    art,
    glow: moves.some((i) => !glowTypes || glowTypes.includes(own(options[i], "type"))),
    label: words.filter((w) => w !== undefined && w !== "").join(", "),
  };
}

/** The moves of one token zone as multisets of symbol ids. */
export function tokenMoves(options, click) {
  if (!click) return [];
  const found = options.flatMap((option, index) => {
    for (const field of click.fields) {
      const value = own(option, field);
      if (value === undefined || value === null) continue;
      const list = Array.isArray(value);
      return [{ index, list, ids: list ? value.map(String) : [String(value)], count: own(option, "count") }];
    }
    return [];
  });
  // Where some moves list several tokens, a move naming a single one takes a pair of it.
  const pairs = found.some((m) => m.list);
  return found.map((m) => {
    const times = Number.isInteger(m.count) && m.count > 0 ? Math.min(m.count, 20) : pairs && !m.list ? 2 : 1;
    return { index: m.index, need: m.list ? m.ids : Array(times).fill(m.ids[0]) };
  });
}

const countOf = (list, id) => list.filter((x) => x === id).length;
const within = (part, whole) => part.every((id) => countOf(part, id) <= countOf(whole, id));

/** The tokens lifted after a click on the stack of `id`. */
export function toggle(selection, id, moves) {
  const more = [...selection, id];
  if (moves.some((m) => within(more, m.need))) return more;
  if (selection.includes(id)) return selection.filter((x) => x !== id);
  // Nothing fits together with what is lifted: start again with this one.
  return moves.some((m) => m.need.includes(id)) ? [id] : selection;
}

/** The moves that take exactly the lifted tokens. */
export const exact = (selection, moves) =>
  moves.filter((m) => m.need.length === selection.length && within(selection, m.need));

/** How many more tokens the closest move still needs, 0 when nothing fits. */
export function missing(selection, moves) {
  const left = moves.filter((m) => within(selection, m.need)).map((m) => m.need.length - selection.length);
  return left.some((n) => n > 0) ? Math.min(...left.filter((n) => n > 0)) : 0;
}

/**
 * The whole table: the market rows, the other shared cards, the banks and the players, each
 * with the move indexes that a click on it may mean.
 */
export function buildTable(presentation, view, { seat, bots = [], options = [] }) {
  const { symbols, cards: styles } = presentation;
  const reached = new Set();
  const cards = new Map();
  const zoneStyles = new Map();
  const zoneTitles = new Map();
  const accents = new Set();
  const reach = (moves) => (moves.forEach((i) => reached.add(i)), moves);

  const makeCard = (data, styleName, zone, moves) => {
    const card = cardModel(data, styleName, { presentation, zone, moves: reach(moves), options });
    card.zone = zone.name;
    if (card.accent !== undefined) accents.add(card.accent);
    for (const [sym] of card.cost) if (styles[styleName].accent) accents.add(sym);
    if (!card.hidden) cards.set(`${styleName}:${card.id}`, card);
    return card;
  };

  const tokenList = (value, zone, clickable) => {
    const moves = clickable ? tokenMoves(options, zone.click) : [];
    const tokens = Object.entries(value).map(([id, n]) => {
      const mine = moves.filter((m) => m.need.includes(id)).map((m) => m.index);
      return { id, n, zone: zone.name, moves: reach(mine) };
    });
    return { name: zone.name, moves, tokens: zone.hideZero ? tokens.filter((t) => t.n) : tokens };
  };

  // Piles are only written out, so their moves stay buttons of their own.
  const pileList = (value, zone) => ({
    title: zone.title,
    text: Object.entries(value)
      .map(([id, n]) => `${Array.isArray(value) ? Number(id) + 1 : (own(symbols, id)?.name ?? id)}: ${n}`)
      .join(", "),
  });

  const table = {
    game: presentation.game,
    symbols,
    seat,
    options,
    rows: [],
    sides: [],
    banks: [],
    piles: [],
    values: [],
    players: [],
    rest: {},
  };
  if (!isObject(view)) return { ...table, rest: view, reached, cards, zoneStyles, zoneTitles, accents: [] };

  const rest = {};
  const used = new Set(presentation.hide ?? []);

  /** Reads one zone of `data`; anything with an unexpected shape stays in the list. */
  const read = (zone, data, clickable, suffix, into) => {
    const value = own(data, zone.key);
    if (value === undefined) return true;
    const named = { ...zone, name: `${zone.key}${suffix}`, click: clickable ? zone.click : undefined };
    zoneTitles.set(zone.key, zone.title);
    if (zone.card) zoneStyles.set(zone.key, zone.card);
    if (zone.type === "tokens" && isObject(value)) into.banks.push({ ...tokenList(value, named, clickable), title: zone.title });
    else if (zone.type === "cards" && Array.isArray(value)) {
      const list = value.map((c) => makeCard(c, zone.card, named, matching(options, named.click, own(c, styles[zone.card].id))));
      into.lists.push({ name: named.name, key: zone.key, title: zone.title, style: zone.card, click: zone.click, cards: list });
    } else if (zone.type === "rows" && Array.isArray(value) && value.every(Array.isArray)) {
      const style = styles[zone.card];
      const counts = zone.counts ? own(data, zone.counts) : undefined;
      value.forEach((row, index) => {
        const rowZone = { ...named, name: `${zone.key}:${index}` };
        // Only the shared rows have decks on the table.
        const left = Array.isArray(counts) && !suffix ? counts[index] : undefined;
        let deck = null;
        if (left !== undefined) {
          const level = style.level ? index + (style.level.base ?? 0) : undefined;
          deck = {
            zone: `deck:${index}`,
            id: index,
            n: left,
            art: style.art && level !== undefined ? `${style.art}-back-${level}` : undefined,
            label: `talia, ${zone.rowTitle} ${index + 1}: ${left}`,
            moves: clickable ? reach(matching(options, zone.deckClick, index)) : [],
          };
        }
        const list = row.map((c) => makeCard(c, zone.card, rowZone, matching(options, named.click, own(c, style.id))));
        const level = style.level ? index : undefined;
        into.rows.push({ name: rowZone.name, key: zone.key, style: zone.card, level, deck, cards: list });
      });
      // Levels grow upwards: the hardest cards are at the far side of the table.
      if (style.level) into.rows.sort((a, b) => b.level - a.level);
    } else if (zone.type === "piles" && (isObject(value) || Array.isArray(value))) {
      into.piles.push(pileList(value, named));
    } else if (zone.type === "value") into.values.push({ key: zone.key, title: zone.title, value });
    else return false;
    return true;
  };

  /** Keys a zone list accounts for, including the deck sizes of rows. */
  const keysOf = (zones) => zones.flatMap((z) => (z.counts ? [z.key, z.counts] : [z.key]));

  for (const zone of presentation.zones) {
    used.add(zone.key);
    if (zone.counts) used.add(zone.counts);
    const value = own(view, zone.key);
    if (zone.type !== "players") {
      const into = { banks: table.banks, lists: table.sides, rows: table.rows, piles: table.piles, values: table.values };
      if (!read(zone, view, true, "", into)) rest[zone.key] = value;
      continue;
    }
    if (!Array.isArray(value)) {
      if (value !== undefined) rest[zone.key] = value;
      continue;
    }
    const known = new Set([...(zone.hide ?? []), ...keysOf(zone.parts)]);
    value.forEach((data, index) => {
      const me = index === seat;
      const into = { banks: [], lists: [], rows: [], piles: [], values: [] };
      const extra = {};
      for (const part of zone.parts) {
        if (!read(part, data, me, `:${index}`, into)) extra[part.key] = own(data, part.key);
      }
      if (!isObject(data)) extra.value = data;
      else for (const [key, v] of Object.entries(data)) if (!known.has(key)) extra[key] = v;
      if (Object.keys(extra).length) rest[`gracz ${index + 1}`] = extra;
      const bought = into.lists.filter((l) => !l.click && styles[l.style].accent);
      table.players.push({
        seat: index,
        me,
        bot: Boolean(bots[index]),
        score: into.values[0]?.value,
        values: into.values.slice(1),
        banks: into.banks,
        counts: into.piles,
        bought: bought.length ? { name: bought[0].name, title: bought[0].title, cards: bought.flatMap((l) => l.cards) } : null,
        // A player's rows of cards are part of the hand.
        hands: [...into.lists.filter((l) => l.click), ...into.rows],
        awards: into.lists.filter((l) => !l.click && !styles[l.style].accent),
      });
    });
  }

  for (const [key, value] of Object.entries(view)) if (!used.has(key)) rest[key] = value;
  const order = Object.keys(symbols);
  return {
    ...table,
    rest,
    reached,
    cards,
    zoneStyles,
    zoneTitles,
    accents: [...accents].sort((a, b) => order.indexOf(a) - order.indexOf(b)),
  };
}

/**
 * Everything a player owns, for the enlarged view. It only holds what the seat's view gave:
 * a card hidden from this seat stays a face-down card with no id, points or cost.
 */
export function details(table, seat) {
  const player = table.players[seat];
  if (!player) return null;
  const rank = (card) => {
    const at = table.accents.indexOf(card.accent);
    return at < 0 ? table.accents.length : at;
  };
  const sections = [];
  const add = (key, title, cards) => {
    const found = sections.find((s) => s.key === key);
    if (found) found.cards.push(...cards);
    else sections.push({ key, title: title ?? table.zoneTitles.get(key) ?? key, cards: [...cards] });
  };
  if (player.bought) {
    const cards = [...player.bought.cards].sort((a, b) => rank(a) - rank(b) || (a.level ?? 0) - (b.level ?? 0));
    add(parseZone(player.bought.name).base, player.bought.title, cards);
  }
  for (const list of [...player.hands, ...player.awards]) add(list.key, list.title, list.cards);
  return {
    seat,
    me: player.me,
    bot: player.bot,
    score: player.score,
    sections,
    tokens: player.banks.flatMap((bank) => bank.tokens.filter((t) => t.n).map(({ id, n }) => ({ id, n }))),
    counts: player.counts,
    values: player.values,
  };
}

/** The card an event moves, looked up through the zones it names, or undefined. */
export function findCard(table, event, id) {
  for (const zone of [event.from, event.to]) {
    const { base } = parseZone(zone);
    for (const [key, style] of table.zoneStyles) {
      if (sameZone(key, base) || (base === "deck" && table.rows.some((r) => r.key === key))) {
        const card = table.cards.get(`${style}:${id}`);
        if (card) return card;
      }
    }
  }
  return undefined;
}

/** The pieces an event moves; null stands for a piece this seat cannot see. */
export function pieces(event) {
  if (Array.isArray(event.cards)) return event.cards;
  const id = event.token ?? event.good ?? event.card ?? event.patron;
  return Array.from({ length: Math.min(event.count ?? 1, 20) }, () => id ?? null);
}
