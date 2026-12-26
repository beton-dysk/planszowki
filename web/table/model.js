// What the canvas table shows, worked out from the presentation file and one seat view.
// No drawing and no DOM here, so that it can be tested in Node.
import { matching } from "../render.js";

/** More resources than this do not get a place of their own on a card. */
const MAX_COLUMNS = 6;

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

/** How many kinds of move the hint at the own area names. */
const MAX_HINTS = 3;

/** What can be done now, e.g. "Weź, kup albo zarezerwuj": the first word of every kind of move. */
export function turnHint(options) {
  const words = [...new Set(options.flatMap((o) => (typeof own(o, "label") === "string" ? [o.label.split(/[\s:]+/)[0]] : [])))]
    .filter(Boolean)
    .map((word, i) => (i ? word.toLowerCase() : word));
  if (words.length > MAX_HINTS) return `${words.slice(0, MAX_HINTS).join(", ")}…`;
  return words.length > 1 ? `${words.slice(0, -1).join(", ")} albo ${words.at(-1)}` : (words[0] ?? "");
}

/** The ids of an amounts object in the one order every screen uses: that of the symbols. */
export function inOrder(symbols, ids) {
  const order = Object.keys(symbols);
  const rank = (id) => (order.includes(id) ? order.indexOf(id) : order.length);
  return [...ids].sort((a, b) => rank(a) - rank(b));
}

/** The text or number colour that reads on `fill` (#rrggbb): the one with more contrast. */
export function onColor(fill, light, dark) {
  const luminance = (hex) => {
    const [r, g, b] = [1, 3, 5].map((at) => {
      const v = parseInt(hex.slice(at, at + 2), 16) / 255;
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  const on = luminance(fill);
  return contrast(on, luminance(light)) >= contrast(on, luminance(dark)) ? light : dark;
}

/**
 * The amounts of `cost` a player does not have yet, as `{ id: missing }`. `discounts` counts
 * the own cards per symbol, `tokens` the own tokens per symbol; tokens of a `wild` symbol
 * stand for any. When they cover everything that is short, nothing is missing; otherwise
 * every short amount is listed, because it is open which one the wild tokens would serve.
 */
export function shortfall(cost, { discounts = {}, tokens = {}, wild = [] }) {
  const short = {};
  for (const [id, n] of cost) {
    const left = n - (own(discounts, id) ?? 0) - (own(tokens, id) ?? 0);
    if (left > 0) short[id] = left;
  }
  const spare = wild.reduce((sum, id) => sum + (own(tokens, id) ?? 0), 0);
  return Object.values(short).reduce((sum, n) => sum + n, 0) > spare ? short : {};
}

/** Edges drawn under a deck: one for every five cards left, so thickness tells the amount. */
export const deckLayers = (n) => (n > 0 ? Math.min(8, Math.ceil(n / 5)) : 0);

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
  const amounts = isObject(cost) ? inOrder(symbols, Object.keys(cost)).map((sym) => [sym, cost[sym]]).filter(([, n]) => n) : [];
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
    const sorted = inOrder(symbols, tokens.map((t) => t.id)).map((id) => tokens.find((t) => t.id === id));
    // `ids` keeps the kinds a hidden zero would drop, so that their places stay.
    const ids = sorted.map((t) => t.id);
    return { name: zone.name, moves, ids, tokens: zone.hideZero ? sorted.filter((t) => t.n) : sorted, limit: zone.limit, pair: zone.pair };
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
      into.lists.push({ name: named.name, key: zone.key, title: zone.title, style: zone.card, click: zone.click, limit: zone.limit, cards: list });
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
    } else if (zone.type === "value") into.values.push({ key: zone.key, title: zone.title, value, goal: zone.goal });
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
        goal: into.values[0]?.goal,
        atLimit: into.banks.some((bank) => bank.limit && bank.tokens.reduce((sum, t) => sum + t.n, 0) >= bank.limit),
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
  markAwards(table, styles);
  for (const player of table.players) player.near = reachesGoal(table, styles, player);
  markMissing(table, seat);
  dimUnaffordable(table);
  return {
    ...table,
    rest,
    reached,
    cards,
    zoneStyles,
    zoneTitles,
    accents: inOrder(symbols, accents),
    columns: costColumns(symbols, styles, accents),
  };
}

/**
 * The fixed places of a cost on a card: every symbol but the wild ones, so that a resource
 * never changes its place. With too many symbols only those seen as accents keep one.
 */
function costColumns(symbols, styles, accents) {
  if (!Object.values(styles).some((s) => s.accent)) return [];
  const all = Object.keys(symbols).filter((id) => !symbols[id].wild);
  return all.length <= MAX_COLUMNS ? all : inOrder(symbols, accents);
}

/**
 * The resources that have a column in a player's area: every one that a bank can hold or a
 * card can give, in the order of the symbols, the wild ones last. They do not depend on what
 * the player has, so that a column never moves. `pile` says whether bought cards go there.
 */
export function resourceColumns(table) {
  const banks = [...table.banks, ...table.players.flatMap((p) => p.banks)];
  const colours = [...(table.columns ?? []), ...(table.accents ?? [])];
  const wild = (id) => Boolean(own(table.symbols, id)?.wild);
  return inOrder(table.symbols, new Set([...colours, ...banks.flatMap((bank) => bank.ids)]))
    .sort((a, b) => wild(a) - wild(b))
    .map((id) => ({ id, pile: !wild(id) && colours.includes(id) }));
}

/** Places for a player's awards of one list: one for every such card that is in the game. */
export function awardPlaces(table, list) {
  const taken = table.players.flatMap((p) => p.awards).filter((l) => l.style === list.style);
  const left = table.sides.filter((side) => side.style === list.style);
  return [...taken, ...left].reduce((sum, l) => sum + l.cards.length, 0);
}

/**
 * A shared list of awards: cards with a name and requirements but no accent, of a kind that
 * players collect. The requirements are met by the bought cards.
 */
function markAwards(table, styles) {
  if (!table.players.some((p) => p.bought)) return;
  for (const side of table.sides) {
    const { title, cost, accent } = styles[side.style];
    side.award = Boolean(title && cost && !accent) && table.players.some((p) => p.awards.some((l) => l.style === side.style));
  }
}

/**
 * The places of an award list: every such award of the game, in the order of the ids, so that
 * none moves. `card` is null once a player has taken it.
 */
export function awardSlots(table, side) {
  const taken = table.players.flatMap((p) => p.awards).filter((l) => l.style === side.style);
  const slots = [
    ...side.cards.map((card) => ({ id: card.id, card })),
    ...taken.flatMap((l) => l.cards).map(({ id }) => ({ id, card: null })),
  ];
  return slots.sort((a, b) => String(a.id).localeCompare(String(b.id), "en", { numeric: true }));
}

/** How far the viewing seat is with each requirement of an award, never as one sum. */
export function awardNeeds(table, card) {
  const { discounts } = holdingsOf(table.players[table.seat]);
  return card.cost.map(([id, need]) => ({ id, need, have: Math.min(need, own(discounts, id) ?? 0) }));
}

/** What `player` owns that pays for things: bought cards per accent and tokens per symbol. */
function holdingsOf(player) {
  const discounts = {};
  for (const card of player?.bought?.cards ?? []) {
    if (card.accent !== undefined) discounts[card.accent] = (own(discounts, card.accent) ?? 0) + 1;
  }
  const tokens = {};
  for (const { id, n } of (player?.banks ?? []).flatMap((bank) => bank.tokens)) tokens[id] = (own(tokens, id) ?? 0) + n;
  return { discounts, tokens };
}

const wildOf = (table) => Object.keys(table.symbols).filter((id) => table.symbols[id].wild);
const pointsOf = (card) => (Number.isFinite(card.points) ? card.points : 0);

/**
 * Whether `player` can reach the score goal with their next move, as far as the viewing seat
 * can tell: with an award that already waits for them, or with a card they can pay for now,
 * together with an award that card completes. Hidden cards are not counted.
 */
function reachesGoal(table, styles, player) {
  const { score, goal } = player;
  if (!goal || !Number.isFinite(score)) return false;
  if (score >= goal) return true;
  const { discounts, tokens } = holdingsOf(player);
  const awards = table.sides.filter((side) => side.award).flatMap((side) => side.cards);
  const award = (counts) =>
    Math.max(0, ...awards.filter((a) => a.cost.every(([id, n]) => (own(counts, id) ?? 0) >= n)).map(pointsOf));
  let best = award(discounts);
  const offered = [
    ...table.rows.flatMap((row) => row.cards),
    ...table.sides.filter((side) => !side.award).flatMap((side) => side.cards),
    ...player.hands.flatMap((hand) => hand.cards),
  ];
  for (const card of player.bought ? offered : []) {
    if (card.hidden || card.title !== undefined || !styles[card.style].cost) continue;
    if (Object.keys(shortfall(card.cost, { discounts, tokens, wild: wildOf(table) })).length) continue;
    const after = card.accent === undefined ? discounts : { ...discounts, [card.accent]: (own(discounts, card.accent) ?? 0) + 1 };
    best = Math.max(best, pointsOf(card) + award(after));
  }
  return score + best >= goal;
}

/**
 * The "take two" mark of a shared stack: null below the threshold, "now" when a move of the
 * viewing seat takes two of them, otherwise "reached". Wild tokens are never taken in pairs.
 */
export function pairMark(table, bank, { id, n }) {
  if (!bank.pair || n < bank.pair || own(table.symbols, id)?.wild) return null;
  return bank.moves.some((m) => countOf(m.need, id) >= 2) ? "now" : "reached";
}

/**
 * Sets `missing` on every card with a cost, as the viewing seat sees it. Cards with a title
 * ask for owned cards, the others for tokens that own cards make cheaper. A table without
 * tokens or bought cards of the seat does not say what is missing.
 */
function markMissing(table, seat) {
  const player = table.players[seat];
  if (!player || (!player.bought && !player.banks.length)) return;
  const { discounts, tokens } = holdingsOf(player);
  const wild = wildOf(table);
  const mark = (card) => {
    if (card.hidden || !card.cost.length) return;
    card.missing = card.title === undefined ? shortfall(card.cost, { discounts, tokens, wild }) : shortfall(card.cost, { discounts });
  };
  table.rows.forEach((row) => row.cards.forEach(mark));
  table.sides.forEach((side) => side.cards.forEach(mark));
  player.hands.forEach((hand) => hand.cards.forEach(mark));
}

/**
 * A frame only points something out while few cards have it. When most market cards can be
 * bought, the frames go and the cards that cannot be are dimmed instead.
 */
function dimUnaffordable(table) {
  const market = table.rows.flatMap((row) => row.cards);
  if (!market.length || market.filter((c) => c.glow).length * 2 <= market.length) return;
  const reserved = table.players[table.seat]?.hands.flatMap((hand) => hand.cards) ?? [];
  for (const card of [...market, ...reserved]) {
    if (card.hidden) continue;
    card.dim = !card.glow;
    card.glow = false;
  }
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
