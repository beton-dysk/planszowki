// The players of a table: the seat's own area at the bottom and the opponents above.
//
// `ui` is the context of components.js plus { model, toMove, lifted(zone, id), onToken,
// onCard(card), onPlayer(seat), winners }. Every piece is registered, so that clicks, flights and tests
// can find it by zone and id.
import { Container, Graphics } from "../vendor/pixi.js";
import { THEME, cardFace, clickable, pile, pileRise, stack, text } from "./components.js";

export const playerName = (player) => `Gracz ${player.seat + 1}`;

/** The turn order number in a circle; it shines while that player decides. */
function order(ui, player, radius) {
  const node = new Container();
  const active = ui.toMove === player.seat;
  if (active) node.addChild(new Graphics().circle(0, 0, radius + 8).fill({ color: THEME.gold, alpha: 0.3 }));
  node.addChild(
    new Graphics()
      .circle(0, 0, radius)
      .fill(active ? THEME.gold : THEME.panel)
      .stroke({ color: active ? THEME.gold : THEME.dim, width: 2, alpha: active ? 1 : 0.6 }),
  );
  node.addChild(text(ui, player.seat + 1, { size: radius * 1.1, color: active ? THEME.dark : THEME.cream, anchor: [0.5, 0.52] }));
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
      color: ui.winners.includes(s) ? "#ffffff" : THEME.gold,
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
    const words = text(ui, counts.join("  "), { size: 16, color: THEME.dim });
    place(ui, below, words, x + 6, floor - 30);
    x += 6 + words.width;
  }
  below.scale.set(Math.min(1, OPPONENT.width / Math.max(1, x)));
  place(ui, node, below, Math.max(0, (OPPONENT.width - x) / 2), OPPONENT.height * (1 - below.scale.y));
  return node;
}

/**
 * The seat's own area across `width` units. Wide screens get one row; narrow ones get the
 * bought cards, the tokens and the reserve on rows of their own.
 */
export function ownArea(ui, player, { width, narrow }) {
  const node = new Container();
  const s = player.seat;
  const cardW = narrow ? 124 : 100;
  const cardH = Math.round(cardW * 1.4);
  const disc = narrow ? 82 : 74;

  const identity = new Container();
  place(ui, identity, order(ui, player, 17), 20, 22);
  place(ui, identity, text(ui, "Ty", { size: 28, anchor: [0, 0.5] }), 46, 22);
  if (player.score !== undefined) {
    const score = text(ui, player.score, { size: 70, color: THEME.gold, anchor: [0.5, 0.5], stroke: true });
    place(ui, identity, score, 62, 78, { kind: "score", zone: `player:${s}`, count: player.score, ox: -40, oy: -36, w: 80, h: 72 });
  }
  const turn = ui.toMove === s ? "Twój ruch" : ui.toMove === null ? "Koniec" : "Czekasz";
  place(ui, identity, text(ui, turn, { size: 19, color: ui.toMove === s ? THEME.gold : THEME.dim, anchor: [0.5, 0.5] }), 62, 128);
  const identityWidth = 140;

  // Patrons sit in a place of their own beside the points, empty until one arrives.
  const patrons = new Container();
  let patronsWidth = 0;
  if (player.awards.length) {
    const awards = player.awards.flatMap((a) => a.cards);
    const w = 84;
    const h = 118;
    // Two lie side by side; more fan out, each still showing its points.
    const step = awards.length > 2 ? 36 : w + 6;
    patronsWidth = w + Math.max(0, awards.length - 1) * step;
    zone(ui, patrons, `patrons:${s}`, 0, 10, w, h);
    if (!awards.length) {
      patrons.addChild(
        new Graphics().roundRect(0, 10, w, h, 6).fill({ color: "#ffffff", alpha: 0.04 }).stroke({ color: THEME.dim, width: 1.5, alpha: 0.35 }),
      );
    }
    awards.forEach((card, i) => playerCard(ui, patrons, card, i * step, 10, w, h));
    const title = text(ui, player.awards[0].title, { size: 14, color: THEME.dim, anchor: [0.5, 0.5] });
    place(ui, patrons, title, w / 2, 140);
  }

  const piles = new Container();
  let pilesWidth = 0;
  if (player.bought) {
    const colours = accents(ui, player);
    pilesWidth = colours.length * 72 - 10;
    zone(ui, piles, player.bought.name, 0, 10, pilesWidth, 130);
    colours.forEach((accent, i) => {
      const count = countOf(player, accent);
      const rise = pileRise(count, 11, 52);
      place(ui, piles, pile(ui, accent, { count, width: 62, height: 88, step: 11, most: 52 }), i * 72, 54, {
        kind: "pile",
        zone: player.bought.name,
        id: accent,
        count,
        oy: -rise,
        w: 62,
        h: 88 + rise,
      });
    });
  }

  const tokens = new Container();
  let tokensWidth = 0;
  for (const bank of player.banks) {
    const held = bank.tokens.filter((t) => t.n);
    zone(ui, tokens, bank.name, tokensWidth, 30, Math.max(1, held.length) * (disc + 8), disc + 20);
    for (const { id, n, moves } of held) {
      const x = tokensWidth + disc / 2 + 4;
      const lifted = ui.lifted(bank.name, id);
      const pieces = stack(ui, id, { count: n, size: disc, step: 9, lifted });
      if (moves.length) clickable(pieces, () => ui.onToken(bank, id));
      // Narrow screens have a row for the tokens; on wide ones they share it with the cards.
      const y = narrow ? 90 : 82;
      place(ui, tokens, pieces, x, y, {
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
      if (n > 1) place(ui, tokens, text(ui, n, { size: 20, anchor: [0.5, 0], stroke: true }), x, y + disc / 2 - 1);
      tokensWidth += disc + 8;
    }
  }

  const cards = new Container();
  let cardsWidth = 0;
  for (const hand of player.hands) {
    zone(ui, cards, hand.name, cardsWidth, 0, cardW, cardH);
    for (const card of hand.cards) {
      playerCard(ui, cards, card, cardsWidth, 0, cardW, cardH);
      cardsWidth += cardW + 10;
    }
  }
  cardsWidth = Math.max(0, cardsWidth - 10);

  const box = { kind: "player", zone: `player:${s}`, id: s, label: playerName(player), h: cardH };

  // The points and the patrons form one block.
  const front = identityWidth + (patronsWidth ? patronsWidth + 8 : 0);

  if (narrow) {
    place(ui, node, identity, 8, 0);
    place(ui, node, patrons, identityWidth + 8, 0);
    piles.scale.set(Math.min(1, (width - front - 16) / Math.max(1, pilesWidth)));
    place(ui, node, piles, front + 8, 0);
    tokens.scale.set(Math.min(1, (width - 16) / Math.max(1, tokensWidth)));
    place(ui, node, tokens, (width - tokensWidth * tokens.scale.x) / 2, 140);
    cards.scale.set(Math.min(1, (width - 16) / Math.max(1, cardsWidth)));
    place(ui, node, cards, (width - cardsWidth * cards.scale.x) / 2, 160 + disc + 40);
    node.boxHeight = 200 + disc + (cardsWidth ? cardH : 0);
    const extra = written(player.counts, player.values);
    if (extra.length) place(ui, node, text(ui, extra.join("   "), { size: 16, color: THEME.dim }), 8, -14);
    openable(ui, node, s, width, node.boxHeight);
    ui.register(node, { ...box, w: width });
    return node;
  }

  const margin = 24;
  const gap = 28;
  const total = front + pilesWidth + tokensWidth + cardsWidth + 3 * gap;
  const scale = Math.min(1, (width - 2 * margin) / total);
  const inner = (width - 2 * margin) / scale;
  place(ui, node, identity, 0, 0);
  place(ui, node, patrons, identityWidth, 0);
  place(ui, node, piles, front + gap, 0);
  // Tokens sit in the middle unless the neighbours need the room.
  const from = front + gap + pilesWidth + gap;
  const to = inner - cardsWidth - gap - tokensWidth;
  place(ui, node, tokens, Math.max(from, Math.min(to, (inner - tokensWidth) / 2)), 0);
  place(ui, node, cards, inner - cardsWidth, 4);
  node.scale.set(scale);
  node.pivot.set(-margin / scale, 0);
  node.boxHeight = cardH + 4;
  const extra = written(player.counts, player.values);
  if (extra.length) place(ui, node, text(ui, extra.join("   "), { size: 16, color: THEME.dim }), front + gap, -18);
  openable(ui, node, s, inner, node.boxHeight);
  ui.register(node, { ...box, w: inner });
  return node;
}
