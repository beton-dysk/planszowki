// Draws a seat view, driven by the game's presentation file (docs/presentation.md).
// Game and model data only goes into text nodes; the only other values used are
// checked colours and the ids of the shapes below.

/** Polish names of the fields that game views use; other keys are shown as they are. */
const WORDS = {
  accepted: "przyjęli", bank: "bank", bonus: "zniżka", card: "karta", cards: "karty", color: "kolor",
  colors: "kolory", cost: "koszt", deckSizes: "talie", give: "oddaje", goods: "towary", hand: "twoja ręka",
  hands: "ręce", id: "nr", known: "wiadomo o graczach", market: "rynek", names: "nazwy", need: "wymaga",
  offer: "oferta", patrons: "mecenasi", pick: "twój wybór", picked: "wybrali", players: "gracze",
  points: "punkty", reserved: "rezerwa", score: "wynik", seen: "widziane ręce", taken: "zebrane",
  tier: "poziom", tokens: "żetony", type: "ruch", want: "chce",
};

/** Fixed outlines in a 24×24 box, one per icon id of the schema. */
export const SHAPES = {
  circle: "M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18z",
  square: "M4 4h16v16H4z",
  diamond: "M12 2l9 10-9 10-9-10z",
  triangle: "M12 3l10 18H2z",
  hexagon: "M7 3h10l5 9-5 9H7l-5-9z",
  star: "M12 2l3 7h7l-6 5 3 8-7-5-7 5 3-8-6-5h7z",
  drop: "M12 2c5 7 7 10 7 13a7 7 0 0 1-14 0c0-3 2-6 7-13z",
  flame: "M13 2c1 5 7 7 7 13a8 7 0 0 1-16 0c0-4 2-6 4-7 0 2 1 3 2 3 2-2 0-5 3-9z",
  leaf: "M21 3C9 3 3 9 4 17l-2 4 2 1 2-4c9 1 15-5 15-15z",
  crown: "M3 7l5 4 4-7 4 7 5-4-2 13H5z",
  coin: "M12 2a10 10 0 1 0 0 20a10 10 0 0 0 0-20zm0 5a5 5 0 1 1 0 10a5 5 0 0 1 0-10z",
};

const SVG = "http://www.w3.org/2000/svg";

export function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const own = (object, key) => (isObject(object) && Object.hasOwn(object, key) ? object[key] : undefined);
const word = (key, labels) => own(labels, key) ?? own(WORDS, key) ?? key;

/** A readable nested list of any JSON value. */
export function tree(value, labels) {
  if (value === null || value === undefined) return "—";
  if (typeof value === "boolean") return value ? "tak" : "nie";
  if (typeof value !== "object") return String(value);
  const entries = Object.entries(value);
  if (!entries.length) return "—";
  if (Array.isArray(value)) {
    if (value.every((v) => v === null || typeof v !== "object")) return value.map((v) => tree(v, labels)).join(", ");
    return el("ol", {}, ...value.map((v) => el("li", {}, tree(v, labels))));
  }
  return el("ul", {}, ...entries.map(([key, v]) => el("li", {}, `${word(key, labels)}: `, tree(v, labels))));
}

/** The text of a move button. */
export function optionLabel(option, index) {
  if (typeof own(option, "label") === "string") return option.label;
  const plain = (v) =>
    isObject(v)
      ? Object.entries(v).map(([k, x]) => `${word(k)}: ${plain(x)}`).join(", ")
      : Array.isArray(v) ? v.map(plain).join(", ") : String(v);
  return `Ruch ${index + 1}: ${plain(option)}`;
}

/** Indexes of the moves that a click on the item `id` may mean. */
export function matching(options, click, id) {
  if (!click || id === null || id === undefined) return [];
  return options.flatMap((option, index) =>
    click.fields.some((field) => {
      const value = own(option, field);
      return Array.isArray(value) ? value.includes(id) : value === id;
    })
      ? [index]
      : [],
  );
}

export function icon(symbol) {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "icon");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(SVG, "path");
  path.setAttribute("d", own(SHAPES, symbol?.icon) ?? SHAPES.circle);
  path.setAttribute("fill-rule", "evenodd");
  if (/^#[0-9a-fA-F]{6}$/.test(symbol?.color)) path.setAttribute("fill", symbol.color);
  svg.append(path);
  return svg;
}

/** Marks a node for animate.js, which looks up zones, rows and pieces by these. */
const tag = (node, name, value) => {
  node.setAttribute(`data-${name}`, String(value));
  return node;
};

/** A picture behind or instead of a drawn shape; `name` is built from checked ids only. */
function picture(game, name, className) {
  const img = el("img", { className, src: `/assets/${game}/${name}.svg`, alt: "" });
  img.setAttribute("aria-hidden", "true");
  return img;
}

/**
 * The table as `view` shows it. `pick(indexes)` is called when an item with legal moves is
 * clicked. Returns the node and the set of move indexes that some item offers.
 */
export function renderTable(presentation, view, { seat, bots = [], options = [], pick }) {
  const { game, symbols, cards: styles, labels } = presentation;
  const reached = new Set();
  const nameOf = (id) => own(symbols, id)?.name ?? String(id);

  /** A button when a click can play something, otherwise a plain box. */
  const item = (className, label, moves, ...children) => {
    moves.forEach((i) => reached.add(i));
    const props = { className: moves.length ? `${className} playable` : className, title: label };
    const node = el(moves.length ? "button" : "div", moves.length ? { ...props, type: "button" } : props, ...children);
    node.setAttribute("aria-label", label);
    if (moves.length) node.addEventListener("click", () => pick(moves));
    else node.setAttribute("role", "group");
    return node;
  };

  const empty = () => el("span", { className: "muted" }, "—");

  /** The level number that the style shows, or undefined. */
  const levelOf = (value, style) => (style.level && Number.isInteger(value) ? value + (style.level.base ?? 0) : undefined);

  /** Puts the card picture of `parts` (an id or a number each) behind the content of `node`. */
  const illustrate = (node, style, ...parts) => {
    if (!style.art) return node;
    node.className += " art-card";
    node.append(picture(game, [style.art, ...parts.filter((p) => p !== undefined)].join("-"), "art"));
    return node;
  };

  /** The picture of a token, or its drawn shape. */
  const tokenFace = (symbol) => (symbol?.art ? picture(game, symbol.art, "token-art") : icon(symbol));

  /** The amounts of a cost in the order of the symbols, the same on every screen. */
  const entries = (cost) => {
    const order = Object.keys(symbols);
    const rank = (id) => (order.includes(id) ? order.indexOf(id) : order.length);
    return Object.entries(cost)
      .filter(([, n]) => n)
      .sort(([a], [b]) => rank(a) - rank(b));
  };

  const amounts = (cost) =>
    el(
      "span",
      { className: "cost" },
      ...entries(cost)
        .map(([id, n]) => el("span", { className: "chip" }, icon(own(symbols, id)), String(n), ...(own(symbols, id) ? [] : [` ${id}`]))),
    );

  const card = (data, style, moves) => {
    if (!isObject(data)) return el("div", { className: "card" }, tree(data, labels));
    const level = levelOf(style.level && own(data, style.level.key), style);
    const levelText = level === undefined ? "" : `${style.level.name} ${level}`;
    if (own(data, style.id) === null) {
      const back = item("card back", `zakryta karta ${levelText}`, [], el("span", {}, "?"), el("small", {}, levelText));
      return level === undefined ? back : illustrate(back, style, "back", level);
    }
    const title = style.title && own(data, style.title);
    const accent = style.accent && own(data, style.accent);
    const points = style.points && own(data, style.points);
    const cost = style.cost && own(data, style.cost);
    const words = [
      title,
      levelText,
      accent !== undefined && `zniżka: ${nameOf(accent)}`,
      points !== undefined && `punkty: ${points}`,
      isObject(cost) &&
        `koszt: ${entries(cost).map(([id, n]) => `${n}× ${nameOf(id)}`).join(", ")}`,
    ];
    const node = item(
      "card",
      words.filter(Boolean).join(", "),
      moves,
      el(
        "span",
        { className: "card-head" },
        el("strong", {}, points ? String(points) : ""),
        ...(accent === undefined ? [] : [icon(own(symbols, accent))]),
      ),
      ...(title === undefined ? [] : [el("span", { className: "card-title" }, String(title))]),
      ...(isObject(cost) ? [amounts(cost)] : []),
    );
    const color = own(symbols, accent)?.color;
    if (/^#[0-9a-fA-F]{6}$/.test(color)) node.style?.setProperty("--accent", color);
    const id = own(data, style.id);
    if (id !== undefined) tag(node, "item", id);
    // A card whose colour or level is unknown has no picture to match.
    if ((style.accent && !own(symbols, accent)) || (style.level && level === undefined)) return node;
    return illustrate(node, style, style.accent ? accent : undefined, level);
  };

  /** Draws one zone from its data, or a list when the data does not have the expected shape. */
  const draw = (zone, data, holder, clickable, inPlayer = false) => {
    const click = clickable ? zone.click : undefined;
    const value = own(data, zone.key);
    if (value === undefined) return null;
    let body;
    let bare = false;
    const nothing = () => {
      bare = true;
      return empty();
    };
    if (zone.type === "value") {
      return tag(el("p", { className: "value" }, `${zone.title}: `, el("strong", {}, tree(value, labels))), "zone", zone.key);
    } else if (zone.type === "tokens" && isObject(value)) {
      const shown = Object.entries(value).filter(([, n]) => !zone.hideZero || n);
      body = el(
        "div",
        { className: "tokens" },
        ...shown.map(([id, n]) =>
          tag(
            item(
              n ? "token" : "token none",
              `${nameOf(id)}: ${n}`,
              matching(options, click, id),
              tokenFace(own(symbols, id)),
              el("strong", {}, String(n)),
              el("small", {}, nameOf(id)),
            ),
            "item",
            id,
          ),
        ),
      );
      if (!shown.length) body = nothing();
    } else if (zone.type === "cards" && Array.isArray(value)) {
      const style = styles[zone.card];
      body = value.length
        ? el("div", { className: "cards" }, ...value.map((c) => card(c, style, matching(options, click, own(c, style.id)))))
        : nothing();
    } else if (zone.type === "rows" && Array.isArray(value) && value.every(Array.isArray)) {
      const style = styles[zone.card];
      const counts = zone.counts && own(holder, zone.counts);
      body = el(
        "div",
        {},
        ...value.map((row, index) => {
          const name = `${zone.rowTitle} ${index + 1}`;
          const left = Array.isArray(counts) ? counts[index] : undefined;
          const deck = [];
          if (left !== undefined) {
            const back = tag(
              item(
                "card back",
                `talia, ${name}: ${left}`,
                clickable ? matching(options, zone.deckClick, index) : [],
                el("strong", {}, String(left)),
                el("small", {}, "talia"),
              ),
              "deck",
              index,
            );
            const level = levelOf(index, style);
            deck.push(level === undefined ? back : illustrate(back, style, "back", level));
          }
          return tag(
            el(
              "div",
              {},
              el("h4", {}, name),
              el("div", { className: "cards" }, ...deck, ...row.map((c) => card(c, style, matching(options, click, own(c, style.id))))),
            ),
            "row",
            index,
          );
        }),
      );
    } else if (zone.type === "piles" && typeof value === "object" && value !== null) {
      body = el(
        "div",
        { className: "cards" },
        ...Object.entries(value).map(([id, n]) => {
          // Array piles are numbered from 1; object piles are named by their symbol.
          const [key, name] = Array.isArray(value) ? [Number(id), String(Number(id) + 1)] : [id, nameOf(id)];
          const pile = item("card back", `${name}: ${n}`, matching(options, click, key), el("strong", {}, tree(n, labels)), el("small", {}, name));
          return tag(pile, "item", key);
        }),
      );
    } else {
      body = el("div", {}, tree(value, labels));
    }
    const section = tag(el("section", { className: "zone" }, el("h3", {}, zone.title), body), "zone", zone.key);
    // A player's empty section takes no room, but keeps its place for the flights of animate.js.
    if (bare && inPlayer) {
      section.className += " vacant";
      section.setAttribute("aria-hidden", "true");
    }
    return section;
  };

  /** Everything no zone shows stays readable. */
  const rest = (data, zones, hide = []) => {
    const used = new Set([...hide, ...zones.flatMap((z) => (z.counts ? [z.key, z.counts] : [z.key]))]);
    const left = Object.entries(data).filter(([key]) => !used.has(key));
    return left.length ? [el("div", { className: "zone" }, tree(Object.fromEntries(left), labels))] : [];
  };

  const players = (zone, list) =>
    el(
      "section",
      {},
      el("h3", {}, zone.title),
      ...list.map((player, index) => {
        const who = index === seat ? " (ty)" : bots[index] ? " (bot)" : "";
        const section = el(
          "section",
          { className: index === seat ? "player mine" : "player" },
          el("h3", {}, `Gracz ${index + 1}${who}`),
          // Only the seat's own items are clickable.
          ...zone.parts.map((part) => draw(part, player, player, index === seat, true)).filter(Boolean),
          ...(isObject(player) ? rest(player, zone.parts, zone.hide) : [el("div", {}, tree(player, labels))]),
        );
        return tag(section, "seat", index);
      }),
    );

  if (!isObject(view)) return { node: el("div", {}, tree(view, labels)), reached };
  const nodes = presentation.zones.map((zone) => {
    const value = own(view, zone.key);
    return zone.type === "players" && Array.isArray(value) ? players(zone, value) : draw(zone, view, view, true);
  });
  return {
    node: el("div", { className: "table" }, ...nodes.filter(Boolean), ...rest(view, presentation.zones, presentation.hide)),
    reached,
  };
}
