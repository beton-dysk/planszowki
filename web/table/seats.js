// The players of a table: the seat's own area at the bottom and the opponents above.
//
// `ui` is the context of components.js plus { model, toMove, lifted(zone, id), onToken,
// onCard(card), onPlayer(seat), winners }. Every piece is registered, so that clicks, flights and tests
// can find it by zone and id.
import { Container, Graphics } from "../vendor/pixi.js";
import { THEME, awardSlot, cardFace, clickable, countPlate, dashed, pile, pileRise, stack, text } from "./components.js";
import { awardPlaces, resourceColumns } from "./model.js";

export const playerName = (player) => `Gracz ${player.seat + 1}`;

/** The turn order number in a circle; it shines while that player decides. */
function order(ui, player, radius) {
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

/** The colours whose bought cards are counted, plus any other accent this player holds. */
function accents(ui, player) {
  const held = (player.bought?.cards ?? []).map((c) => c.accent);
  return [...ui.model.accents, ...held.filter((a) => a !== undefined && !ui.model.accents.includes(a))];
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

/** The size of an opponent's panel. */
export const OPPONENT = { width: 414, height: 136 };

/**
 * An opponent, laid out like the own area but smaller: name, awards, reserve and points on
 * top, the fanned piles of bought cards and the token stacks below.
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
  place(ui, top, order(ui, player, 15), 15, 20);
  const name = text(ui, `${playerName(player)}${player.bot ? " (bot)" : ""}`, { size: 19, anchor: [0, 0.5] });
  place(ui, top, name, 38, 20);
  let x = 38 + name.width + 14;
  zone(ui, top, `patrons:${s}`, x, 2, 26, 36);
  for (const card of player.awards.flatMap((a) => a.cards)) {
    playerCard(ui, top, { ...card, points: undefined, cost: [], title: undefined }, x, 2, 26, 36);
    x += 30;
  }
  for (const hand of player.hands) {
    zone(ui, top, hand.name, x, 2, 28, 39);
    for (const card of hand.cards) {
      playerCard(ui, top, { ...card, cost: [], points: undefined, title: undefined }, x, 1, 28, 39);
      x += 32;
    }
  }
  if (player.score !== undefined) {
    const score = text(ui, player.score, {
      size: 38,
      color: ui.winners.includes(s) ? "#ffffff" : THEME.cream,
      anchor: [0, 0.5],
      stroke: true,
    });
    x += 10;
    place(ui, top, score, x, 20, { kind: "score", zone: `player:${s}`, count: player.score, oy: -20, w: 40, h: 40 });
    x += score.width;
  }
  place(ui, node, top, Math.max(0, (OPPONENT.width - x) / 2), 0);

  const below = new Container();
  const floor = OPPONENT.height;
  x = 0;
  if (player.bought) {
    const colours = accents(ui, player);
    zone(ui, below, player.bought.name, 0, floor - 86, colours.length * 38, 86);
    for (const accent of colours) {
      const count = countOf(player, accent);
      const rise = pileRise(count, 8, 40);
      place(ui, below, pile(ui, accent, { count, width: 34, height: 46, step: 8, most: 40 }), x, floor - 46, {
        kind: "pile",
        zone: player.bought.name,
        id: accent,
        count,
        oy: -rise,
        w: 34,
        h: 46 + rise,
      });
      x += 38;
    }
    x += 14;
  }
  for (const bank of player.banks) {
    const held = bank.tokens.filter((t) => t.n);
    zone(ui, below, bank.name, x, floor - 80, Math.max(1, held.length) * 39, 78);
    for (const { id, n } of held) {
      place(ui, below, stack(ui, id, { count: n, size: 36, step: 7 }), x + 18, floor - 20, {
        kind: "stack",
        zone: bank.name,
        id,
        count: n,
        ox: -18,
        oy: -18,
        w: 36,
        h: 36,
      });
      x += 39;
    }
  }
  const counts = written(player.counts, player.values);
  if (counts.length) {
    const words = text(ui, counts.join("  "), { size: 16, color: THEME.quiet });
    place(ui, below, words, x + 6, floor - 30);
    x += 6 + words.width;
  }
  below.scale.set(Math.min(1, OPPONENT.width / Math.max(1, x)));
  place(ui, node, below, Math.max(0, (OPPONENT.width - x) / 2), OPPONENT.height * (1 - below.scale.y));
  return node;
}

/** Sizes of a resource column; the pile and the token stack stand on the line `base`. */
export const COLUMN = { pileW: 56, pileH: 84, step: 11, most: 52, disc: 56, inner: 8, gap: 22, base: 142, digit: 24 };

/**
 * One column per resource, each with the pile of bought cards and the token stack side by
 * side on one baseline. A column is there, dim, when the player has nothing of it, so its
 * place never changes. Returns the width used.
 */
export function columns(ui, parent, player, sizes = COLUMN) {
  const { pileW, pileH, step, most, disc, inner, gap, base, digit } = sizes;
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
      const pieces = stack(ui, id, { count: n, size: disc, step: 9, lifted });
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
    place(ui, node, text(ui, words, { size: 15, color: THEME.quiet, anchor: [0, 0.5], font: THEME.digits }), 0, y);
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
const handWidth = (hand, cardW) => (hand.limit ?? 3) * (cardW + 10) - 10;

/** A reserve or hand in `width` units: full card faces, then the empty places. */
function handArea(ui, parent, hand, x, { width, cardW, cardH }) {
  zone(ui, parent, hand.name, x, 0, width, cardH);
  const places = Math.max(hand.cards.length, handPlaces(hand));
  // More cards than fit lie over one another.
  const step = places > 1 ? Math.min(cardW + 10, (width - cardW) / (places - 1)) : 0;
  for (let i = hand.cards.length; i < places; i++) {
    const empty = new Container({ children: [dashed(cardW, cardH, cardW * 0.067)] });
    if (i === hand.cards.length && hand.title) {
      const words = text(ui, hand.title.toLowerCase(), { size: 16, color: THEME.quiet, anchor: [0.5, 0.5], font: THEME.digits, wrap: cardW - 8, align: "center" });
      words.position.set(cardW / 2, cardH / 2);
      empty.addChild(words);
    }
    place(ui, parent, empty, x + i * step, 0);
  }
  hand.cards.forEach((card, i) => playerCard(ui, parent, card, x + i * step, 0, cardW, cardH));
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
  if (player.score !== undefined) {
    const score = text(ui, player.score, { size: 70, anchor: [0.5, 0.5], stroke: true });
    place(ui, identity, score, 62, 78, { kind: "score", zone: `player:${s}`, count: player.score, ox: -40, oy: -36, w: 80, h: 72 });
  }
  const turn = ui.toMove === s ? "Twój ruch" : ui.toMove === null ? "Koniec" : "Czekasz";
  place(ui, identity, text(ui, turn, { size: 19, color: ui.toMove === s ? THEME.cream : THEME.quiet, anchor: [0.5, 0.5] }), 62, 128);
  const identityWidth = 130;

  const resources = new Container();
  const resourcesWidth = columns(ui, resources, player);

  const side = holdings(ui, player);
  const sideWidth = player.awards.length || player.banks.some((b) => b.limit) ? HOLDINGS : 0;

  const hands = new Container();
  const fixed = player.hands.map((hand) => handWidth(hand, cardW));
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
    handArea(ui, hands, hand, cardsWidth, { width: w, cardW, cardH });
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
