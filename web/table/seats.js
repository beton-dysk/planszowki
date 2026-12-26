// The players of a table: the seat's own area at the bottom and the opponents above.
//
// `ui` is the context of components.js plus { model, toMove, lifted(zone, id), onToken,
// onCard(card), onPlayer(seat), winners }. Every piece is registered, so that clicks, flights and tests
// can find it by zone and id.
import { Container, Graphics } from "../vendor/pixi.js";
import { THEME, awardSlot, cardFace, clickable, countPlate, dashed, notice, pile, pileRise, scoreMark, stack, text } from "./components.js";
import { awardPlaces, resourceColumns } from "./model.js";

export const playerName = (player) => `Gracz ${player.seat + 1}`;

/**
 * The colour of small words: brighter on the light behind the player to move, and always in the
 * seat's own area, so that they stay readable while it is dim.
 */
const quietFor = (ui, seat) => (ui.toMove === seat || ui.model.seat === seat ? THEME.cream : THEME.quiet);

/** The turn order number in a circle; it shines while that player decides. */
export function order(ui, player, radius) {
  const node = new Container();
  const active = ui.toMove === player.seat;
  if (active) node.addChild(new Graphics().circle(0, 0, radius + 8).fill({ color: THEME.cream, alpha: 0.25 }));
  node.addChild(
    new Graphics()
      .circle(0, 0, radius)
      .fill(active ? THEME.cream : THEME.zone)
      .stroke({ color: active ? THEME.cream : THEME.quiet, width: 2, alpha: active ? 1 : 0.6 }),
  );
  node.addChild(text(ui, player.seat + 1, { size: radius * 1.1, color: active ? THEME.ink : THEME.cream, anchor: [0.5, 0.52] }));
  return node;
}

const countOf = (player, accent) => player.bought.cards.filter((c) => c.accent === accent).length;

/** Places `node` in `parent` and records its box, given relative to the node's position. */
function place(ui, parent, node, x, y, meta) {
  node.position.set(x, y);
  parent.addChild(node);
  if (meta) ui.register(node, meta);
  return node;
}

/** An area that pieces can fly to even while it is empty. */
function zone(ui, parent, name, x, y, width, height) {
  place(ui, parent, new Container(), x, y, { kind: "zone", zone: name, w: width, h: height });
}

/** A click on a player's area, between the pieces too, opens the enlarged view. */
function openable(ui, node, seat, width, height) {
  node.addChildAt(new Graphics().rect(0, 0, width, height).fill({ color: "#ffffff", alpha: 0.001 }), 0);
  clickable(node, () => ui.onPlayer(seat));
}

/** A card of a player: clickable when a move plays it. */
export function playerCard(ui, parent, card, x, y, width, height) {
  const node = cardFace(ui, card, width, height);
  if (card.moves.length) clickable(node, () => ui.onCard(card));
  return place(ui, parent, node, x, y, {
    kind: "card",
    zone: card.zone,
    id: card.id,
    label: card.label,
    playable: card.moves.length > 0,
    glow: card.glow,
    w: width,
    h: height,
  });
}

/** Piles and values have no pieces of their own: they are written out. */
export const written = (piles, values) => [
  ...piles.map((p) => `${p.title}: ${p.text}`),
  ...values.map((v) => `${v.title}: ${typeof v.value === "object" ? JSON.stringify(v.value) : v.value}`),
];

/** The points out of the goal: centred on x,y, or from x on with `left`. `most` is the widest. */
function score(ui, parent, player, x, y, { size, most = Infinity, left = false }) {
  const color = ui.winners.includes(player.seat) ? "#ffffff" : THEME.cream;
  const node = scoreMark(ui, player.score, { goal: player.goal, near: player.near, size, color, quiet: quietFor(ui, player.seat) });
  const { boxWidth: w, boxHeight: h } = node;
  node.scale.set(Math.min(1, most / w));
  place(ui, parent, node, left ? x + w / 2 : x, y, {
    kind: "score",
    zone: `player:${player.seat}`,
    count: player.score,
    near: player.near,
    ox: -w / 2,
    oy: -h / 2,
    w,
    h,
  });
  return w;
}

/** The size of an opponent's area. */
export const OPPONENT = { width: 504, height: 122 };

/** The columns and reserved cards of an opponent: the own ones, smaller. */
const SMALL_COLUMN = { pileW: 28, pileH: 44, step: 6, most: 28, disc: 30, tokenStep: 5, inner: 3, gap: 9, base: 112, digit: 20 };
const SMALL_HAND = { cardW: 34, cardH: 48, space: 4 };

/**
 * An opponent, with the columns and notation of the own area: on top the turn order number,
 * name, points, taken awards and a warning at the token limit; below the piles of bought
 * cards with the token stacks, and the reserved cards as far as the seat view shows them.
 */
export function opponent(ui, player) {
  const node = new Container();
  const s = player.seat;
  openable(ui, node, s, OPPONENT.width, OPPONENT.height);
  ui.register(node, {
    kind: "player",
    zone: `player:${s}`,
    id: s,
    label: playerName(player),
    w: OPPONENT.width,
    h: OPPONENT.height,
  });

  const top = new Container();
  place(ui, top, order(ui, player, 14), 14, 18);
  const name = text(ui, `${playerName(player)}${player.bot ? " (bot)" : ""}`, { size: 18, anchor: [0, 0.5] });
  place(ui, top, name, 34, 18);
  let x = 34 + name.width + 10;
  if (player.score !== undefined) x += score(ui, top, player, x, 18, { size: 30, left: true }) + 10;
  for (const list of player.awards) {
    zone(ui, top, list.name, x, 6, 24, 24);
    for (const card of list.cards) {
      place(ui, top, awardSlot(ui, true, 24), x + 12, 18, {
        kind: "card",
        zone: list.name,
        id: card.id,
        label: card.label,
        playable: false,
        ox: -12,
        oy: -12,
        w: 24,
        h: 24,
      });
      x += 27;
    }
  }
  if (player.atLimit) {
    const warning = notice(ui, "limit żetonów");
    place(ui, top, warning, x + 4, 18, { kind: "limit", zone: `player:${s}`, id: s, oy: -11, w: warning.width, h: 22 });
    x += 4 + warning.width;
  }
  // The header stops short of the right end, where the button of the page's moves may lie.
  top.scale.set(Math.min(1, (OPPONENT.width - 16) / Math.max(1, x)));
  place(ui, node, top, 0, 0);

  const below = new Container();
  const { base } = SMALL_COLUMN;
  x = columns(ui, below, player, SMALL_COLUMN) + 14;
  for (const hand of player.hands) {
    const width = handWidth(hand, SMALL_HAND);
    handArea(ui, below, hand, x, { ...SMALL_HAND, width, y: base - SMALL_HAND.cardH, bare: true, color: quietFor(ui, s) });
    x += width + 10;
  }
  x -= player.hands.length ? 10 : 14;
  const counts = written(player.counts, player.values);
  if (counts.length) {
    const words = text(ui, counts.join("  "), { size: 16, color: THEME.quiet });
    place(ui, below, words, x + 8, base - 30);
    x += 8 + words.width;
  }
  below.scale.set(Math.min(1, OPPONENT.width / Math.max(1, x)));
  place(ui, node, below, Math.max(0, (OPPONENT.width - x * below.scale.x) / 2), base * (1 - below.scale.y));
  return node;
}

/** Sizes of a resource column; the pile and the token stack stand on the line `base`. */
export const COLUMN = { pileW: 56, pileH: 84, step: 11, most: 52, disc: 56, tokenStep: 9, inner: 8, gap: 22, base: 142, digit: 24 };

/**
 * One column per resource, each with the pile of bought cards and the token stack side by
 * side on one baseline. A column is there, dim, when the player has nothing of it, so its
 * place never changes. Returns the width used.
 */
export function columns(ui, parent, player, sizes = COLUMN) {
  const { pileW, pileH, step, most, disc, tokenStep, inner, gap, base, digit } = sizes;
  let x = 0;
  for (const { id, pile: coloured } of resourceColumns(ui.model)) {
    const bought = coloured && player.bought;
    const banks = player.banks.filter((bank) => player.banks.length === 1 || bank.ids.includes(id));
    if (!bought && !banks.length) continue;
    if (bought) {
      const count = countOf(player, id);
      const rise = pileRise(count, step, most);
      place(ui, parent, pile(ui, id, { count, width: pileW, height: pileH, step, most }), x, base - pileH, {
        kind: "pile",
        zone: player.bought.name,
        id,
        count,
        oy: -rise,
        w: pileW,
        h: pileH + rise,
      });
      x += pileW + inner;
    }
    for (const bank of banks) {
      const { n, moves } = bank.tokens.find((t) => t.id === id) ?? { n: 0, moves: [] };
      const lifted = ui.lifted(bank.name, id);
      const pieces = stack(ui, id, { count: n, size: disc, step: tokenStep, lifted });
      if (moves.length) clickable(pieces, () => ui.onToken(bank, id));
      place(ui, parent, pieces, x + disc / 2, base - disc / 2, {
        kind: "stack",
        zone: bank.name,
        id,
        count: n,
        playable: moves.length > 0,
        lifted,
        ox: -disc / 2,
        oy: -disc / 2,
        w: disc,
        h: disc,
      });
      // Up to four are seen at a glance; from five on the number helps.
      if (n >= 5) place(ui, parent, countPlate(ui, n, digit), x + disc - 6, base - digit / 2 + 2);
      x += disc + inner;
    }
    x += gap - inner;
  }
  const width = Math.max(0, x - gap);
  for (const name of [player.bought?.name, ...player.banks.map((b) => b.name)]) {
    if (name) zone(ui, parent, name, 0, base - pileH, width, pileH);
  }
  return width;
}

/** The width of the token limit and the awards. */
const HOLDINGS = 230;

/** A limit as places in two groups of five, filled by the tokens held. */
function limitDots(ui, held, limit) {
  const g = new Graphics();
  const places = Math.max(limit, held);
  const dense = places > 20;
  const perRow = dense ? 20 : 10;
  const pitch = dense ? 10.5 : 20;
  const radius = pitch * 0.4;
  for (let i = 0; i < places; i++) {
    const column = i % perRow;
    g.circle(column * pitch + Math.floor(column / 5) * pitch * 0.6 + radius + 1, Math.floor(i / perRow) * pitch, radius);
    // Beyond the limit: tokens that have to be given back.
    if (i >= limit) g.fill(THEME.table).stroke({ color: THEME.cream, width: 3 });
    else if (i < held) g.fill(THEME.cream);
    else g.fill({ color: "#ffffff", alpha: 0.03 }).stroke({ color: THEME.quiet, width: 1.5 });
  }
  return g;
}

/** The token limit above the places for awards. */
function holdings(ui, player) {
  const node = new Container();
  const label = (words, y) =>
    place(ui, node, text(ui, words, { size: 15, color: quietFor(ui, player.seat), anchor: [0, 0.5], font: THEME.digits }), 0, y);
  let y = 24;
  for (const bank of player.banks.filter((b) => b.limit)) {
    const held = bank.tokens.reduce((sum, t) => sum + t.n, 0);
    label(`żetony, limit ${bank.limit}`, y);
    place(ui, node, limitDots(ui, held, bank.limit), 0, y + 24);
    y += 64;
  }
  y = Math.max(y, 88);
  for (const list of player.awards) {
    const places = Math.max(list.cards.length, awardPlaces(ui.model, list));
    // Smaller places when there are many, so that they stay apart.
    const size = Math.max(16, Math.min(40, Math.floor((HOLDINGS - 4 * (places - 1)) / Math.max(1, places))));
    const step = places > 1 ? Math.min(size + 6, (HOLDINGS - size) / (places - 1)) : 0;
    label(list.title.toLowerCase(), y);
    zone(ui, node, list.name, 0, y + 12, HOLDINGS, size);
    for (let i = 0; i < places; i++) {
      const card = list.cards[i];
      const meta = card && { kind: "card", zone: list.name, id: card.id, label: card.label, playable: false, ox: -size / 2, oy: -size / 2, w: size, h: size };
      place(ui, node, awardSlot(ui, Boolean(card), size), size / 2 + i * step, y + 32, meta);
    }
    y += 68;
  }
  return node;
}

/** The places a hand keeps even when it is empty. */
const handPlaces = (hand) => hand.limit ?? Math.max(1, Math.min(3, hand.cards.length));
/** The width a hand always has, so that its size does not move the other pieces. */
const handWidth = (hand, { cardW, space = 10 }) => (hand.limit ?? 3) * (cardW + space) - space;

/**
 * A reserve or hand in `width` units: the card faces, then the empty places. A `bare` one, of
 * an opponent, has only its name above the cards.
 */
function handArea(ui, parent, hand, x, { width, cardW, cardH, y = 0, space = 10, bare = false, color = THEME.quiet }) {
  zone(ui, parent, hand.name, x, y, width, cardH);
  const places = bare ? hand.cards.length : Math.max(hand.cards.length, handPlaces(hand));
  // More cards than fit lie over one another.
  const step = places > 1 ? Math.min(cardW + space, (width - cardW) / (places - 1)) : 0;
  const name = (size, options) => text(ui, hand.title.toLowerCase(), { size, color, font: THEME.digits, ...options });
  if (bare && hand.title) place(ui, parent, name(14, { anchor: [0, 1] }), x, y - 4);
  for (let i = hand.cards.length; !bare && i < places; i++) {
    const empty = new Container({ children: [dashed(cardW, cardH, cardW * 0.067)] });
    if (i === hand.cards.length && hand.title) {
      const words = name(16, { anchor: [0.5, 0.5], wrap: cardW - 8, align: "center" });
      words.position.set(cardW / 2, cardH / 2);
      empty.addChild(words);
    }
    place(ui, parent, empty, x + i * step, y);
  }
  hand.cards.forEach((card, i) => playerCard(ui, parent, card, x + i * step, y, cardW, cardH));
}

/**
 * The seat's own area across `width` units: the points, a column per resource, the token
 * limit with the awards, and the reserve. Wide screens get one row; narrow ones get the
 * columns and the reserve on rows of their own. Nothing moves when a count changes.
 */
export function ownArea(ui, player, { width, narrow }) {
  const node = new Container();
  const s = player.seat;
  const cardW = narrow ? 124 : 100;
  const cardH = Math.round(cardW * 1.4);

  const identity = new Container();
  place(ui, identity, order(ui, player, 17), 20, 22);
  place(ui, identity, text(ui, "Ty", { size: 28, anchor: [0, 0.5] }), 46, 22);
  if (player.score !== undefined) score(ui, identity, player, 62, 78, { size: player.goal === undefined ? 70 : 60, most: 128 });
  const identityWidth = 130;

  const resources = new Container();
  const resourcesWidth = columns(ui, resources, player);

  const side = holdings(ui, player);
  const sideWidth = player.awards.length || player.banks.some((b) => b.limit) ? HOLDINGS : 0;

  const hands = new Container();
  const fixed = player.hands.map((hand) => handWidth(hand, { cardW }));
  const nominal = fixed.reduce((sum, w) => sum + w + 20, -20);
  const gap = 28;
  const margin = 24;
  const left = identityWidth + gap + resourcesWidth + gap + (sideWidth ? sideWidth + gap : 0);
  const scale = narrow ? 1 : Math.min(1, (width - 2 * margin) / (left + Math.max(0, nominal)));
  const inner = (width - 2 * margin) / scale;
  // A hand without a limit may grow into the room that is free.
  const spare = narrow ? width - 16 - nominal : inner - left - nominal;
  let cardsWidth = 0;
  player.hands.forEach((hand, i) => {
    const wanted = hand.limit ? fixed[i] : hand.cards.length * (cardW + 10) - 10;
    const w = Math.max(fixed[i], Math.min(wanted, fixed[i] + Math.max(0, spare) / player.hands.length));
    handArea(ui, hands, hand, cardsWidth, { width: w, cardW, cardH, color: quietFor(ui, s) });
    cardsWidth += w + 20;
  });
  cardsWidth = Math.max(0, cardsWidth - 20);

  const box = { kind: "player", zone: `player:${s}`, id: s, label: playerName(player), h: cardH };
  const extra = written(player.counts, player.values);

  if (narrow) {
    place(ui, node, identity, 8, 0);
    place(ui, node, side, identityWidth + gap, 0);
    resources.scale.set(Math.min(1, (width - 16) / Math.max(1, resourcesWidth)));
    place(ui, node, resources, (width - resourcesWidth * resources.scale.x) / 2, 150);
    const top = 150 + (COLUMN.base + 20) * resources.scale.y;
    hands.scale.set(Math.min(1, (width - 16) / Math.max(1, cardsWidth)));
    place(ui, node, hands, (width - cardsWidth * hands.scale.x) / 2, top);
    node.boxHeight = top + (cardsWidth ? cardH * hands.scale.y : 0);
    if (extra.length) place(ui, node, text(ui, extra.join("   "), { size: 16, color: THEME.quiet }), 8, -14);
    openable(ui, node, s, width, node.boxHeight);
    ui.register(node, { ...box, w: width });
    return node;
  }

  place(ui, node, identity, 0, 0);
  place(ui, node, resources, identityWidth + gap, 0);
  place(ui, node, side, identityWidth + gap + resourcesWidth + gap, 0);
  place(ui, node, hands, inner - cardsWidth, 4);
  node.scale.set(scale);
  node.pivot.set(-margin / scale, 0);
  node.boxHeight = cardH + 4;
  if (extra.length) place(ui, node, text(ui, extra.join("   "), { size: 16, color: THEME.quiet }), identityWidth + gap, -18);
  openable(ui, node, s, inner, node.boxHeight);
  ui.register(node, { ...box, w: inner });
  return node;
}
