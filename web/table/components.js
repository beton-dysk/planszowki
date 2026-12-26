// The pieces a table is built from: token, stack, card, deck, pile and button. They take names,
// colours and picture names from the presentation file, so any game and any art style can
// use them; shapes are only drawn where there is no picture.
//
// `ui` is { symbols, pictures, resolution, register, model }.
import { Container, Graphics, GraphicsPath, Rectangle, Sprite, Text, Texture } from "../vendor/pixi.js";
import { SHAPES } from "../render.js";
import { deckLayers, inOrder, onColor } from "./model.js";

/**
 * The palette, in three levels of brightness: a dark table, light cards, dark numbers on them.
 * Resource colours are not here; they come from the presentation file.
 */
export const THEME = {
  table: "#17131F",
  zone: "#292238",
  zoneActive: "#3A3150",
  card: "#E2DBCC",
  ink: "#1C1A22",
  cream: "#F3EDE0",
  quiet: "#A99FBC",
  /** The accent has one meaning, "you can do this now", and no other use. */
  can: "#7DEBFF",
  font: 'Cinzel, "Trajan Pro", "Palatino Linotype", "Book Antiqua", Palatino, Georgia, serif',
  /** Numbers that are compared: plain bold digits. */
  digits: '"Fira Sans", "Segoe UI", Roboto, system-ui, sans-serif',
};

/** Cards narrower than this are only a colour and a symbol. */
const SMALL = 60;

const own = (object, key) => (object && Object.hasOwn(object, key) ? object[key] : undefined);
export const colorOf = (ui, id) => own(ui.symbols, id)?.color ?? "#8888aa";

export function text(ui, content, { size = 18, color = THEME.cream, anchor = [0, 0], stroke, wrap, align, font = THEME.font } = {}) {
  const style = {
    fontFamily: font,
    fontSize: size,
    fontWeight: "700",
    fill: color,
    ...(stroke ? { stroke: { color: "#000000", width: size * 0.16, join: "round" } } : {}),
    ...(wrap ? { wordWrap: true, wordWrapWidth: wrap, lineHeight: size * 1.1 } : {}),
    ...(align ? { align } : {}),
  };
  const node = new Text({ text: String(content), style, resolution: ui.resolution });
  node.anchor.set(...anchor);
  return node;
}

/** The frame of a piece that can be used now, around a box whose top left corner is at 0,0. */
export function canFrame(width, height, radius) {
  const g = new Graphics();
  for (const spread of [9, 6]) {
    g.roundRect(-spread, -spread, width + 2 * spread, height + 2 * spread, radius + spread).fill({ color: THEME.can, alpha: 0.12 });
  }
  return g.roundRect(-2, -2, width + 4, height + 4, radius + 2).stroke({ color: THEME.can, width: 3 });
}

/** Makes `node` react to clicks and taps. */
export function clickable(node, onTap) {
  node.eventMode = "static";
  node.cursor = "pointer";
  // A piece answers for itself: the area under it must not react to the same tap.
  node.on("pointertap", (event) => {
    event.stopPropagation();
    onTap();
  });
  return node;
}

/** A token of the symbol `id`, centred on 0,0. */
export function token(ui, id, size) {
  const node = new Container();
  const symbol = own(ui.symbols, id);
  const picture = ui.pictures.get(symbol?.art);
  if (picture) {
    const sprite = new Sprite(picture);
    sprite.anchor.set(0.5);
    sprite.setSize(size, size);
    node.addChild(sprite);
    return node;
  }
  node.addChild(
    new Graphics()
      .circle(0, 0, size / 2)
      .fill(colorOf(ui, id))
      .stroke({ color: THEME.ink, width: size * 0.06 }),
  );
  node.addChild(mark(ui, id, size * 0.58));
  return node;
}

/** The bare symbol of `id`, centred on 0,0, in the colour that reads on the symbol's colour. */
function mark(ui, id, size) {
  const color = onColor(colorOf(ui, id), THEME.cream, THEME.ink);
  const shape = new Graphics().path(new GraphicsPath(own(SHAPES, own(ui.symbols, id)?.icon) ?? SHAPES.circle)).fill(color);
  shape.pivot.set(12, 12);
  shape.scale.set(size / 24);
  return shape;
}

/**
 * A card of the colour of `id` as a small marker with its symbol, centred on 0,0. One that is
 * still asked for (`filled` false) is only an outline with a faint symbol.
 */
export function cardMarker(ui, id, width, height, { filled = true, edge = THEME.ink } = {}) {
  const node = new Container();
  const color = colorOf(ui, id);
  const box = new Graphics().roundRect(-width / 2, -height / 2, width, height, 3);
  if (filled) box.fill(color).stroke({ color: edge, width: 1, alpha: 0.6 });
  else box.fill({ color, alpha: 0.28 }).stroke({ color: THEME.quiet, width: 1.5, alpha: 0.85 });
  const symbol = mark(ui, id, Math.min(width, height) * 0.76);
  if (!filled) symbol.alpha = 0.45;
  node.addChild(box, symbol);
  return node;
}

/**
 * A score with its goal, centred on 0,0. On a light plate when the goal is within one move.
 * `boxWidth` and `boxHeight` hold the plate whether it is drawn or not.
 */
export function scoreMark(ui, score, { goal, near = false, size, color = THEME.cream, quiet = THEME.quiet }) {
  const node = new Container();
  const big = text(ui, score, { size, color: near ? THEME.ink : color, anchor: [0, 0.5], font: THEME.digits });
  const small =
    goal === undefined
      ? null
      : text(ui, `z ${goal}`, { size: Math.max(15, size * 0.4), color: near ? THEME.ink : quiet, anchor: [0, 0.5], font: THEME.digits });
  const width = big.width + (small ? size * 0.14 + small.width : 0);
  node.boxWidth = width + size * 0.4;
  node.boxHeight = size * 1.15;
  if (near) node.addChild(new Graphics().roundRect(-node.boxWidth / 2, -node.boxHeight / 2, node.boxWidth, node.boxHeight, size * 0.2).fill(THEME.cream));
  big.position.set(-width / 2, 0);
  node.addChild(big);
  if (small) {
    small.position.set(width / 2 - small.width, size * 0.16);
    node.addChild(small);
  }
  return node;
}

/** A short warning on a light pill; 0,0 is the middle of its left end. */
export function notice(ui, words) {
  const node = new Container();
  const label = text(ui, words, { size: 14, color: THEME.ink, anchor: [0, 0.5], font: THEME.digits });
  label.position.set(10, 0);
  node.addChild(new Graphics().roundRect(0, -11, label.width + 20, 22, 11).fill(THEME.card), label);
  return node;
}

/**
 * A physical stack of `count` tokens; 0,0 is the centre of the bottom disc. It is a pile of
 * solid discs: each one sticks out by `step` below the next and has one bright edge, so that
 * they can be counted by eye. Only a disc with nothing on it shows the token's face. An
 * empty stack keeps a dim token in its place.
 */
export function stack(ui, id, { count, size, step = size * 0.13, lifted = 0 }) {
  const node = new Container();
  const shown = Math.min(count, 12);
  if (!(shown > 0)) {
    const ghost = token(ui, id, size);
    ghost.alpha = 0.22;
    node.addChild(ghost);
    return node;
  }
  const rise = Math.min(step, (step * 6) / Math.max(1, shown - 1));
  node.addChild(new Graphics().ellipse(0, size * 0.42, size * 0.54, size * 0.16).fill({ color: "#000000", alpha: 0.35 }));
  const raised = Math.max(0, Math.min(lifted, shown));
  const r = size / 2;
  for (let i = 0; i < shown; i++) {
    const up = i >= shown - raised;
    const y = -i * rise - (up ? size * 0.3 + (i - (shown - raised)) * rise : 0);
    if (up) node.addChild(new Graphics().circle(0, y, size * 0.6).fill({ color: THEME.cream, alpha: 0.25 }));
    if (i === shown - 1 || i === shown - raised - 1) {
      const face = token(ui, id, size);
      face.y = y;
      node.addChild(face);
    } else {
      node.addChild(new Graphics().circle(0, y, r - 0.5).fill(colorOf(ui, id)).stroke({ color: THEME.ink, width: size * 0.035 }));
    }
    node.addChild(
      new Graphics()
        .arc(0, y, r - size * 0.04, 0.12 * Math.PI, 0.88 * Math.PI)
        .stroke({ color: THEME.cream, alpha: 0.85, width: Math.max(1.2, size * 0.025) }),
    );
  }
  return node;
}

/** An exact number beside or on a stack, centred on 0,0; dim when there is nothing. */
export function countPlate(ui, n, size) {
  const node = new Container();
  const words = text(ui, n, { size: size * 0.7, color: THEME.ink, anchor: [0.5, 0.5], font: THEME.digits });
  const width = Math.max(size, words.width + size * 0.4);
  node.addChild(new Graphics().roundRect(-width / 2, -size / 2, width, size, size * 0.2).fill(THEME.card), words);
  if (!n) node.alpha = 0.45;
  return node;
}

/** The "take two" mark, centred on 0,0; it has the accent only while it can be done now. */
export function pairBadge(ui, now) {
  const color = now ? THEME.can : THEME.quiet;
  return new Container({
    children: [
      new Graphics().roundRect(-22, -14, 44, 28, 14).fill(THEME.zone).stroke({ color, width: now ? 3 : 1.5 }),
      text(ui, "×2", { size: 18, color, anchor: [0.5, 0.52], font: THEME.digits }),
    ],
  });
}

/** A round place for an award, centred on 0,0: a crown once it is taken. */
export function awardSlot(ui, taken, size) {
  const node = new Container();
  const circle = new Graphics().circle(0, 0, size / 2);
  if (!taken) {
    node.addChild(circle.fill({ color: "#ffffff", alpha: 0.03 }).stroke({ color: THEME.quiet, width: 1.5, alpha: 0.6 }));
    return node;
  }
  const crown = new Graphics().path(new GraphicsPath(SHAPES.crown)).fill(THEME.cream);
  crown.pivot.set(12, 12);
  crown.scale.set((size * 0.6) / 24);
  node.addChild(circle.fill(THEME.zoneActive).stroke({ color: THEME.cream, width: 2 }), crown);
  return node;
}

/** The size of one award in the list of awards. */
export const AWARD = { width: 300, height: 92 };

/**
 * An award and how far the viewing seat is with it: a round badge with its points, its name
 * and one card-shaped piece for every card asked for, filled when owned, grouped by colour.
 * `card` null is the empty place of a taken award. 0,0 is the top left.
 */
export function awardRow(ui, card, needs = []) {
  const node = new Container();
  const middle = AWARD.height / 2;
  if (!card) {
    const empty = awardSlot(ui, false, 68);
    empty.position.set(36, middle);
    node.addChild(empty);
    return node;
  }
  if (card.glow) node.addChild(canFrame(AWARD.width, AWARD.height, 40));
  const crown = new Graphics().path(new GraphicsPath(SHAPES.crown)).fill(THEME.cream);
  crown.pivot.set(12, 12);
  crown.position.set(36, middle - 15);
  node.addChild(new Graphics().circle(36, middle, 34).fill(THEME.zoneActive), crown);
  if (card.points) {
    const points = text(ui, card.points, { size: 28, anchor: [0.5, 0.5], font: THEME.digits });
    points.position.set(36, middle + 11);
    node.addChild(points);
  }
  const room = AWARD.width - 84;
  if (card.title !== undefined) {
    const title = text(ui, card.title, { size: 17, color: THEME.cream, anchor: [0, 0.5] });
    title.scale.set(Math.min(1, room / Math.max(1, title.width)));
    title.position.set(82, middle - 22);
    node.addChild(title);
  }
  const pieces = new Container();
  let x = 0;
  for (const { id, need, have } of needs) {
    // No game asks for this many; the limit only keeps unexpected data from stalling the page.
    for (let i = 0; i < Math.min(need, 20); i++) {
      const piece = cardMarker(ui, id, 21, 29, { filled: i < have, edge: THEME.cream });
      piece.position.set(x + 10.5, 0);
      pieces.addChild(piece);
      x += 24;
    }
    x += 9;
  }
  pieces.scale.set(Math.min(1, room / Math.max(1, x - 12)));
  pieces.position.set(82, middle + 14);
  node.addChild(pieces);
  return node;
}

/** Cropped copies of pictures, one per picture and shape of window. */
const crops = new WeakMap();

/** The part of `picture` that fills a window of `aspect`; `focus` is where to keep it (0 top, 1 bottom). */
function cropped(picture, aspect, focus) {
  const key = `${aspect.toFixed(3)}:${focus}`;
  let made = crops.get(picture);
  if (!made) crops.set(picture, (made = new Map()));
  let part = made.get(key);
  if (!part) {
    const { width, height } = picture.source;
    const w = Math.min(width, height * aspect);
    const h = w / aspect;
    part = new Texture({ source: picture.source, frame: new Rectangle((width - w) / 2, (height - h) * focus, w, h) });
    made.set(key, part);
  }
  return part;
}

/** The colour band at the top of a card: its points on a badge and the symbol it gives. */
function header(ui, card, width, height, radius) {
  const node = new Container();
  const fill = card.accent === undefined ? THEME.zoneActive : colorOf(ui, card.accent);
  node.addChild(new Graphics().roundRect(0, 0, width, height, radius).fill(fill).rect(0, height - radius, width, radius).fill(fill));
  if (card.points) {
    const w = width * 0.25;
    const x = width * 0.06;
    node.addChild(
      new Graphics().roundRect(x, height * 0.08, w, height * 1.02, radius * 0.8).fill(THEME.cream).stroke({ color: THEME.ink, width: 1, alpha: 0.4 }),
    );
    const points = text(ui, card.points, { size: height * 0.82, color: THEME.ink, anchor: [0.5, 0.5], font: THEME.digits });
    points.position.set(x + w / 2, height * 0.6);
    node.addChild(points);
  }
  if (card.accent !== undefined) {
    const small = width < SMALL;
    const symbol = mark(ui, card.accent, height * (small ? 0.8 : 0.72));
    symbol.position.set(small ? width / 2 : width - height * 0.62, height / 2);
    node.addChild(symbol);
  }
  return node;
}

/**
 * The amounts of a card in the fixed order of the symbols, each as symbol and number. A cost
 * paid with tokens has round markers, one that asks for cards has card-shaped ones. An
 * amount the viewing seat does not have yet stands on a dark pill.
 */
function costs(ui, card, width, height, top) {
  const node = new Container();
  const square = card.title !== undefined;
  const amounts = new Map(card.cost);
  const fixed = square ? [] : (ui.model?.columns ?? []);
  const columns = fixed.length ? inOrder(ui.symbols, new Set([...fixed, ...amounts.keys()])) : [...amounts.keys()];
  const pad = width * 0.035;
  const slot = (width - 2 * pad) / Math.max(columns.length, 4);
  const x0 = (width - slot * columns.length) / 2 + slot / 2;
  const area = height - top;
  const size = Math.min(slot * 0.92, area * 0.42);
  const digits = Math.min(slot * 1.04, area * 0.46);
  const markerY = top + area * 0.27;
  const numberY = top + area * 0.72;
  columns.forEach((id, i) => {
    const x = x0 + i * slot;
    const n = amounts.get(id);
    if (n === undefined) {
      node.addChild(new Graphics().circle(x, markerY, Math.max(1, size * 0.09)).fill({ color: THEME.ink, alpha: 0.2 }));
      return;
    }
    if (square) {
      const card = cardMarker(ui, id, size * 0.84, size * 1.1);
      card.position.set(x, markerY);
      node.addChild(card);
    } else {
      node.addChild(new Graphics().circle(x, markerY, size / 2).fill(colorOf(ui, id)).stroke({ color: THEME.ink, width: 1, alpha: 0.6 }));
      const symbol = mark(ui, id, size * 0.64);
      symbol.position.set(x, markerY);
      node.addChild(symbol);
    }
    const missing = card.missing?.[id] > 0;
    const amount = text(ui, n, { size: digits, color: missing ? THEME.cream : THEME.ink, anchor: [0.5, 0.5], font: THEME.digits });
    amount.position.set(x, numberY);
    if (missing) {
      const w = Math.min(slot - 1, Math.max(amount.width + 6, digits * 0.82));
      node.addChild(new Graphics().roundRect(x - w / 2, numberY - digits * 0.57, w, digits * 1.14, digits * 0.28).fill(THEME.ink));
    }
    node.addChild(amount);
  });
  return node;
}

/** The back of a face-down card. */
function back(ui, art, width, height, radius) {
  const node = new Container();
  const picture = ui.pictures.get(art);
  if (picture) {
    const sprite = new Sprite(picture);
    sprite.setSize(width, height);
    node.addChild(sprite);
  } else {
    node.addChild(new Graphics().roundRect(0, 0, width, height, radius).fill(THEME.zoneActive).stroke({ color: THEME.quiet, width: 1.5 }));
    const question = text(ui, "?", { size: width * 0.5, color: THEME.quiet, anchor: [0.5, 0.5] });
    question.position.set(width / 2, height / 2);
    node.addChild(question);
  }
  return node;
}

/**
 * A card (model.js) of the given size; 0,0 is its top left corner. From the top: the colour
 * band, the picture (decoration only), and the title and cost on the plain light field.
 */
export function cardFace(ui, card, width, height) {
  const node = new Container();
  const radius = width * 0.067;
  if (card.glow) node.addChild(canFrame(width, height, radius));
  node.addChild(new Graphics().roundRect(2, 4, width, height, radius).fill({ color: "#000000", alpha: 0.35 }));
  if (card.hidden) {
    node.addChild(back(ui, card.art, width, height, radius));
    return node;
  }
  node.addChild(new Graphics().roundRect(0, 0, width, height, radius).fill(THEME.card));

  // A small card is its colour and its points; the rest is in the enlarged view.
  if (width < SMALL) {
    const band = height * 0.42;
    node.addChild(header(ui, { ...card, points: undefined }, width, band, radius));
    if (card.points) {
      const points = text(ui, card.points, { size: height * 0.36, color: THEME.ink, anchor: [0.5, 0.5], font: THEME.digits });
      points.position.set(width / 2, band + (height - band) / 2);
      node.addChild(points);
    }
    if (card.dim) node.addChild(new Graphics().roundRect(0, 0, width, height, radius).fill({ color: THEME.table, alpha: 0.6 }));
    return node;
  }

  const titled = card.title !== undefined;
  const band = height * 0.17;
  const costTop = card.cost.length ? height * 0.69 : height * 0.95;
  const artTop = band + height * 0.04;
  const artWidth = width * 0.86;
  const artHeight = costTop - artTop - (titled ? height * 0.16 : height * 0.01);
  const artLeft = (width - artWidth) / 2;
  node.addChild(new Graphics().roundRect(artLeft, artTop, artWidth, artHeight, radius * 0.6).fill(THEME.zone));
  const picture = ui.pictures.get(card.art);
  if (picture) {
    // The margin of the window stays dark, so the picture never reaches the data.
    const inset = width * 0.02;
    const w = artWidth - 2 * inset;
    const h = artHeight - 2 * inset;
    const sprite = new Sprite(cropped(picture, w / h, card.title === undefined ? 0.5 : 0.2));
    sprite.position.set(artLeft + inset, artTop + inset);
    sprite.setSize(w, h);
    node.addChild(sprite);
  }
  node.addChild(header(ui, card, width, band, radius));
  if (titled) {
    const title = text(ui, card.title, {
      size: Math.max(10, width * 0.1),
      color: THEME.ink,
      anchor: [0.5, 0.5],
      wrap: width * 0.92,
      align: "center",
    });
    title.position.set(width / 2, costTop - height * 0.07);
    node.addChild(title);
  }
  if (card.cost.length) node.addChild(costs(ui, card, width, height, costTop));
  if (card.dim) node.addChild(new Graphics().roundRect(0, 0, width, height, radius).fill({ color: THEME.table, alpha: 0.6 }));
  return node;
}

/** A dashed rounded box: the place of something that is not there. */
export function dashed(width, height, radius) {
  const g = new Graphics();
  const dash = 9;
  const gap = 7;
  const side = (x0, y0, x1, y1) => {
    const length = Math.hypot(x1 - x0, y1 - y0);
    for (let at = 0; at < length; at += dash + gap) {
      const to = Math.min(length, at + dash);
      g.moveTo(x0 + ((x1 - x0) * at) / length, y0 + ((y1 - y0) * at) / length).lineTo(
        x0 + ((x1 - x0) * to) / length,
        y0 + ((y1 - y0) * to) / length,
      );
    }
  };
  side(radius, 0, width - radius, 0);
  side(width, radius, width, height - radius);
  side(width - radius, height, radius, height);
  side(0, height - radius, 0, radius);
  return g.stroke({ color: THEME.quiet, width: 2, alpha: 0.55 });
}

/**
 * A face-down deck with the number of cards left. It gets thicker with every five cards,
 * each edge below the top card standing for them; an empty deck leaves a dashed place.
 */
export function deck(ui, { art, n }, width, height) {
  const node = new Container();
  const radius = width * 0.067;
  if (!(n > 0)) {
    node.addChild(dashed(width, height, radius));
    return node;
  }
  const layers = deckLayers(n);
  const edge = width * 0.022;
  const w = width - layers * edge;
  const h = height - layers * edge;
  for (let i = layers; i > 0; i--) {
    node.addChild(
      new Graphics()
        .roundRect(i * edge, i * edge, w, h, radius)
        .fill(THEME.zoneActive)
        .stroke({ color: THEME.cream, width: 1, alpha: 0.75 }),
    );
  }
  node.addChild(back(ui, art, w, h, radius));
  // A count is a helper: it stays smaller than the numbers of a cost.
  const left = text(ui, `zostało ${n}`, { size: width * 0.11, anchor: [0.5, 0.5], font: THEME.digits });
  left.position.set(w / 2, h - width * 0.13);
  const plate = Math.min(w - 6, left.width + width * 0.12);
  node.addChild(
    new Graphics().roundRect((w - plate) / 2, left.y - width * 0.085, plate, width * 0.17, width * 0.05).fill({ color: THEME.ink, alpha: 0.9 }),
    left,
  );
  return node;
}

/** How far a pile of `count` cards reaches above its front card. */
export const pileRise = (count, step, most) => Math.max(0, count - 1) * Math.min(step, most / Math.max(1, count - 1));

/**
 * Owned cards of one colour: a fan of plain cards, each sticking out above the next, with the
 * count on the front one. 0,0 is the top left of the front card.
 */
export function pile(ui, id, { count, width, height, step = height * 0.12, most = height * 0.6 }) {
  const node = new Container();
  const radius = width * 0.09;
  if (!count) {
    node.addChild(new Graphics().roundRect(0, 0, width, height, radius).fill({ color: "#ffffff", alpha: 0.05 }));
    return node;
  }
  const each = count > 1 ? pileRise(count, step, most) / (count - 1) : 0;
  for (let i = count - 1; i >= 0; i--) {
    const y = -i * each;
    node.addChild(
      new Graphics().roundRect(0, y, width, height, radius).fill(colorOf(ui, id)).stroke({ color: THEME.ink, width: 1.5 }),
      new Graphics()
        .moveTo(radius, y + 1.5)
        .lineTo(width - radius, y + 1.5)
        .stroke({ color: "#ffffff", alpha: 0.6, width: 1.2 }),
    );
  }
  const color = onColor(colorOf(ui, id), THEME.cream, THEME.ink);
  // On a narrow pile the number takes more of the width, so that it stays readable.
  const number = text(ui, count, { size: Math.max(width * 0.55, Math.min(18, width * 0.65)), color, anchor: [0.5, 0.5], font: THEME.digits });
  number.position.set(width / 2, height / 2);
  node.addChild(number);
  return node;
}

/**
 * A button centred on 0,0. A disabled one cannot be pressed. Only an enabled primary button
 * has the accent: it plays a move now.
 */
export function button(ui, label, onTap, { primary = true, enabled = true, size = 20, minWidth = 120 } = {}) {
  const node = new Container();
  const accented = primary && enabled;
  const words = text(ui, label, { size, color: accented ? THEME.ink : THEME.cream, anchor: [0.5, 0.5] });
  const width = Math.max(minWidth, words.width + size * 2);
  const height = size * 2.1;
  node.addChild(
    new Graphics()
      .roundRect(-width / 2, -height / 2, width, height, height / 2)
      .fill(accented ? THEME.can : THEME.zone)
      .stroke({ color: accented ? THEME.can : THEME.quiet, width: 2 }),
    words,
  );
  if (enabled) clickable(node, onTap);
  else node.alpha = 0.5;
  node.boxWidth = width;
  node.boxHeight = height;
  return node;
}
