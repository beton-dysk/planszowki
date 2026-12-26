// The presentation file of a game (web/present/<game id>.json), format in docs/presentation.md.
// It may hold only names, colours, icon ids, art names and keys of the seat view: nothing
// that could become markup or a style sheet. Art names are keys, so the only URLs built
// from them point into web/assets/<game id>/.

export const ICONS = ["circle", "square", "diamond", "triangle", "hexagon", "star", "drop", "flame", "leaf", "crown", "coin"] as const;

export interface Sym {
  name: string;
  color: string;
  icon: (typeof ICONS)[number];
  /** Token picture: web/assets/<game>/<art>.svg */
  art?: string;
  /** A token of this symbol pays for any other one. */
  wild?: boolean;
}

/** Which keys of a card object show what. */
export interface CardStyle {
  id: string;
  title?: string;
  accent?: string;
  points?: string;
  cost?: string;
  level?: { key: string; name: string; base?: number };
  /** Card pictures: web/assets/<game>/<art>[-<accent>][-<level>].svg and <art>-back-<level>.svg */
  art?: string;
}

/** A move matches a clicked item when one of these keys of the move is (or lists) its id. */
export interface Click {
  fields: string[];
  /** Move types that light the item up on the canvas; without it any move does. */
  glow?: string[];
}

export type Part =
  | {
      type: "value";
      key: string;
      title: string;
      /** On a player's score: the points that end the game, shown beside it. */
      goal?: number;
    }
  | {
      type: "tokens";
      key: string;
      title: string;
      hideZero?: boolean;
      click?: Click;
      /** The most tokens a player may hold, shown as places to fill. */
      limit?: number;
      /** A stack with at least this many gives two tokens of a kind; wild ones never do. */
      pair?: number;
    }
  | { type: "cards"; key: string; title: string; card: string; click?: Click; limit?: number }
  | { type: "piles"; key: string; title: string; click?: Click }
  | {
      type: "rows";
      key: string;
      title: string;
      card: string;
      rowTitle: string;
      click?: Click;
      /** Face-down deck sizes, one per row, and what a click on a deck plays (id: row index). */
      counts?: string;
      deckClick?: Click;
    };

export type Zone = Part | { type: "players"; key: string; title: string; parts: Part[]; hide?: string[] };

export interface Presentation {
  version: 1;
  game: string;
  symbols: Record<string, Sym>;
  cards: Record<string, CardStyle>;
  /** Polish names of view keys that no zone shows. */
  labels?: Record<string, string>;
  /** View keys that are not shown at all. */
  hide?: string[];
  zones: Zone[];
}

const KEY = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
const COLOR = /^#[0-9a-fA-F]{6}$/;
const RESERVED = new Set(["__proto__", "constructor", "prototype"]);
const MAX_ITEMS = 64;

type Check = (value: unknown, path: string, errors: string[]) => void;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const rule =
  (ok: (v: unknown) => boolean, expected: string): Check =>
  (v, path, errors) => {
    if (!ok(v)) errors.push(`${path}: expected ${expected}`);
  };

const isKey = (v: unknown): boolean => typeof v === "string" && KEY.test(v) && !RESERVED.has(v);
const key = rule(isKey, "a key");
// No control characters and no angle brackets: names are plain words.
const text = rule((v) => typeof v === "string" && v.length > 0 && v.length <= 60 && !/[\p{Cc}<>]/u.test(v), "plain text");
const bool = rule((v) => typeof v === "boolean", "a boolean");
const integer = rule((v) => Number.isInteger(v) && Math.abs(v as number) <= 1000, "a small integer");

const goal = rule((v) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 1000, "a score goal");
const amount = rule((v) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= MAX_ITEMS, "a positive amount");

/** An object with exactly these keys; a key ending in "?" is optional. */
const shape =
  (fields: Record<string, Check>): Check =>
  (v, path, errors) => {
    if (!isObject(v)) return void errors.push(`${path}: expected an object`);
    const known = new Set<string>();
    for (const [name, check] of Object.entries(fields)) {
      const optional = name.endsWith("?");
      const field = optional ? name.slice(0, -1) : name;
      known.add(field);
      if (Object.hasOwn(v, field)) check(v[field], `${path}.${field}`, errors);
      else if (!optional) errors.push(`${path}.${field}: missing`);
    }
    for (const name of Object.keys(v)) if (!known.has(name)) errors.push(`${path}.${name}: unknown field`);
  };

const list =
  (item: Check): Check =>
  (v, path, errors) => {
    if (!Array.isArray(v) || v.length > MAX_ITEMS) return void errors.push(`${path}: expected a short list`);
    v.forEach((x, i) => item(x, `${path}[${i}]`, errors));
  };

const map =
  (item: Check): Check =>
  (v, path, errors) => {
    if (!isObject(v) || Object.keys(v).length > MAX_ITEMS) return void errors.push(`${path}: expected a small object`);
    for (const [name, x] of Object.entries(v)) {
      key(name, `${path} key "${name}"`, errors);
      item(x, `${path}.${name}`, errors);
    }
  };

const click = shape({ fields: list(key), "glow?": list(key) });
const base = { type: rule(() => true, ""), key, title: text };
const PARTS: Record<string, Check> = {
  value: shape({ ...base, "goal?": goal }),
  tokens: shape({ ...base, "hideZero?": bool, "click?": click, "limit?": amount, "pair?": amount }),
  cards: shape({ ...base, card: key, "click?": click, "limit?": amount }),
  piles: shape({ ...base, "click?": click }),
  rows: shape({ ...base, card: key, rowTitle: text, "click?": click, "counts?": key, "deckClick?": click }),
};

const oneOf =
  (kinds: Record<string, Check>): Check =>
  (v, path, errors) => {
    const type = isObject(v) ? v.type : undefined;
    if (typeof type !== "string" || !Object.hasOwn(kinds, type)) return void errors.push(`${path}.type: unknown zone type`);
    kinds[type]!(v, path, errors);
  };

const zone = oneOf({ ...PARTS, players: shape({ ...base, parts: list(oneOf(PARTS)), "hide?": list(key) }) });

const presentation = shape({
  version: rule((v) => v === 1, "1"),
  game: key,
  symbols: map(
    shape({
      name: text,
      color: rule((v) => typeof v === "string" && COLOR.test(v), "a #rrggbb colour"),
      icon: rule((v) => (ICONS as readonly unknown[]).includes(v), `one of ${ICONS.join(", ")}`),
      "art?": key,
      "wild?": bool,
    }),
  ),
  cards: map(
    shape({
      id: key,
      "title?": key,
      "accent?": key,
      "points?": key,
      "cost?": key,
      "level?": shape({ key, name: text, "base?": integer }),
      "art?": key,
    }),
  ),
  "labels?": map(text),
  "hide?": list(key),
  zones: list(zone),
});

/** Problems of a parsed presentation file; empty when it is valid. */
export function checkPresentation(value: unknown): string[] {
  const errors: string[] = [];
  presentation(value, "$", errors);
  if (errors.length) return errors;
  const { cards, zones } = value as Presentation;
  for (const z of zones.flatMap((z) => (z.type === "players" ? z.parts : [z]))) {
    if ((z.type === "cards" || z.type === "rows") && !Object.hasOwn(cards, z.card)) errors.push(`unknown card style "${z.card}"`);
  }
  return errors;
}
