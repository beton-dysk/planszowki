// The pieces a table is built from: token, stack, card, pile and button. They take names,
// colours and picture names from the presentation file, so any game and any art style can
// use them; shapes are only drawn where there is no picture.
//
// `ui` is { symbols, pictures, resolution, register }.
import { Container, Graphics, GraphicsPath, Sprite, Text } from "../vendor/pixi.js";
import { SHAPES } from "../render.js";

export const THEME = {
  cream: "#efe3c6",
  dim: "#b9a9d0",
  gold: "#e8c14a",
  dark: "#1c1a22",
  panel: "#2a2436",
  font: 'Cinzel, "Trajan Pro", "Palatino Linotype", "Book Antiqua", Palatino, Georgia, serif',
};

const own = (object, key) => (object && Object.hasOwn(object, key) ? object[key] : undefined);
export const colorOf = (ui, id) => own(ui.symbols, id)?.color ?? "#8888aa";

export function text(ui, content, { size = 18, color = THEME.cream, anchor = [0, 0], stroke, wrap, align } = {}) {
  const style = {
    fontFamily: THEME.font,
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

/** A soft gold halo around a box whose top left corner is at 0,0. */
export function glow(width, height, radius) {
  const g = new Graphics();
  for (const spread of [12, 8, 4]) {
    g.roundRect(-spread, -spread, width + 2 * spread, height + 2 * spread, radius + spread).fill({ color: THEME.gold, alpha: 0.1 });
  }
  return g.roundRect(-1.5, -1.5, width + 3, height + 3, radius + 1).stroke({ color: THEME.gold, width: 3 });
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
      .stroke({ color: THEME.dark, width: size * 0.06 }),
  );
  const shape = new Graphics().path(new GraphicsPath(own(SHAPES, symbol?.icon) ?? SHAPES.circle)).fill(THEME.cream);
  shape.pivot.set(12, 12);
  shape.scale.set((size * 0.55) / 24);
  node.addChild(shape);
  return node;
}

/**
 * A physical stack of `count` tokens; 0,0 is the centre of the bottom disc. Every disc sticks
 * out by `step` below the next one and has a bright edge, so that they can be counted by eye.
 */
export function stack(ui, id, { count, size, step = size * 0.13, lifted = 0 }) {
  const node = new Container();
  const shown = Math.min(count, 12);
  const rise = Math.min(step, (step * 6) / Math.max(1, shown - 1));
  node.addChild(new Graphics().ellipse(0, size * 0.42, size * 0.54, size * 0.16).fill({ color: "#000000", alpha: 0.35 }));
  if (!shown) {
    node.addChild(new Graphics().circle(0, 0, size * 0.44).fill({ color: "#ffffff", alpha: 0.04 }).stroke({ color: THEME.dim, width: 2, alpha: 0.3 }));
    return node;
  }
  const raised = Math.min(lifted, shown);
  const r = size / 2;
  for (let i = 0; i < shown; i++) {
    const up = i >= shown - raised;
    const y = -i * rise - (up ? size * 0.3 + (i - (shown - raised)) * rise : 0);
    if (up) node.addChild(new Graphics().circle(0, y, size * 0.6).fill({ color: THEME.gold, alpha: 0.3 }));
    const disc = token(ui, id, size);
    disc.y = y;
    node.addChild(disc);
    const edge = new Graphics()
      .arc(0, y, r - 0.5, 0.08 * Math.PI, 0.92 * Math.PI)
      .stroke({ color: "#ffffff", alpha: 0.75, width: Math.max(1, size * 0.022) });
    node.addChild(edge);
  }
  return node;
}

/** The amounts of a card: coloured discs, or small squares where the card asks for cards. */
function costs(ui, card, width, height) {
  const node = new Container();
  const square = card.title !== undefined;
  const count = card.cost.length;
  const size = Math.min(width * (square ? 0.22 : 0.23), (width * 0.92) / count - 2);
  const gap = 2;
  const x0 = (width - count * size - (count - 1) * gap) / 2 + size / 2;
  const y = height * (square ? 0.84 : 0.895);
  if (!square) {
    node.addChild(new Graphics().roundRect(3, y - size / 2 - 3, width - 6, size + 6, 6).fill({ color: "#0c0b11", alpha: 0.85 }));
  }
  card.cost.forEach(([id, n], i) => {
    const x = x0 + i * (size + gap);
    const shape = new Graphics();
    if (square) shape.roundRect(x - size / 2, y - size * 0.6, size, size * 1.2, 3);
    else shape.circle(x, y, size / 2);
    node.addChild(shape.fill(colorOf(ui, id)).stroke({ color: THEME.cream, width: 1.5 }));
    const amount = text(ui, n, { size: size * 0.62, color: "#ffffff", anchor: [0.5, 0.52], stroke: true });
    amount.position.set(x, y);
    node.addChild(amount);
  });
  return node;
}

/** A card (model.js) of the given size; 0,0 is its top left corner. */
export function cardFace(ui, card, width, height) {
  const node = new Container();
  const radius = width * 0.067;
  if (card.glow) node.addChild(glow(width, height, radius));
  node.addChild(new Graphics().roundRect(2, 4, width, height, radius).fill({ color: "#000000", alpha: 0.35 }));
  const picture = ui.pictures.get(card.art);
  if (picture) {
    const sprite = new Sprite(picture);
    sprite.setSize(width, height);
    node.addChild(sprite);
  } else {
    node.addChild(
      new Graphics().roundRect(0, 0, width, height, radius).fill(THEME.panel).stroke({ color: THEME.dim, width: 1.5, alpha: 0.5 }),
    );
    if (card.accent !== undefined) node.addChild(new Graphics().roundRect(0, 0, width, height * 0.07, radius).fill(colorOf(ui, card.accent)));
  }
  if (card.hidden) {
    if (!picture) {
      const mark = text(ui, "?", { size: width * 0.5, color: THEME.dim, anchor: [0.5, 0.5] });
      mark.position.set(width / 2, height / 2);
      node.addChild(mark);
    }
    return node;
  }
  if (card.points) {
    const points = text(ui, card.points, { size: height * 0.17, stroke: true });
    points.position.set(width * 0.07, height * 0.005);
    node.addChild(points);
  }
  if (card.accent !== undefined) {
    const gem = token(ui, card.accent, width * 0.27);
    gem.position.set(width * 0.81, height * 0.105);
    node.addChild(gem);
  }
  if (card.title !== undefined) {
    const title = text(ui, card.title, {
      size: Math.max(11, width * 0.125),
      anchor: [0.5, 0.5],
      wrap: width * 0.84,
      align: "center",
      stroke: true,
    });
    title.position.set(width / 2, height * 0.62);
    node.addChild(title);
  }
  if (card.cost.length) node.addChild(costs(ui, card, width, height));
  return node;
}

/** A face-down deck: the back of its level and the number of cards left. */
export function deck(ui, { art, n }, width, height) {
  const node = new Container();
  // The edges of the cards below.
  for (let i = Math.min(2, n); i > 0; i--) {
    node.addChild(new Graphics().roundRect(-i * 3, -i * 3, width, height, width * 0.067).fill("#3b2a4a").stroke({ color: THEME.dark, width: 1.5 }));
  }
  const face = cardFace(ui, { hidden: true, art, cost: [] }, width, height);
  face.alpha = n ? 1 : 0.3;
  node.addChild(face);
  const left = text(ui, n, { size: width * 0.22, anchor: [0.5, 0.5], stroke: true });
  left.position.set(width / 2, height / 2);
  node.addChild(left);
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
      new Graphics().roundRect(0, y, width, height, radius).fill(colorOf(ui, id)).stroke({ color: THEME.dark, width: 1.5 }),
      new Graphics()
        .moveTo(radius, y + 1.5)
        .lineTo(width - radius, y + 1.5)
        .stroke({ color: "#ffffff", alpha: 0.6, width: 1.2 }),
    );
  }
  const number = text(ui, count, { size: width * 0.55, color: "#ffffff", anchor: [0.5, 0.5], stroke: true });
  number.position.set(width / 2, height / 2);
  node.addChild(number);
  return node;
}

/** A button centred on 0,0. A disabled one cannot be pressed. */
export function button(ui, label, onTap, { primary = true, enabled = true, size = 20, minWidth = 120 } = {}) {
  const node = new Container();
  const words = text(ui, label, { size, color: primary ? THEME.dark : THEME.cream, anchor: [0.5, 0.5] });
  const width = Math.max(minWidth, words.width + size * 2);
  const height = size * 2.1;
  node.addChild(
    new Graphics()
      .roundRect(-width / 2, -height / 2, width, height, height / 2)
      .fill(primary ? THEME.gold : THEME.panel)
      .stroke({ color: THEME.gold, width: 2 }),
    words,
  );
  if (enabled) clickable(node, onTap);
  else node.alpha = 0.5;
  node.boxWidth = width;
  node.boxHeight = height;
  return node;
}
