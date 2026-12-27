// The order for a new game: feature sliders, the relation between players and the
// world it plays in. It travels with the card, so that every model step sees it.
import { readFileSync } from "node:fs";

export const RELATIONS: Record<string, string> = {
  rywalizacja: "każdy na siebie",
  pelna_kooperacja: "wszyscy razem przeciw grze",
  ukryty_zdrajca: "razem, ale ktoś po cichu zdradza",
  druzyny: "drużyny",
  jeden_na_wszystkich: "jeden na wszystkich",
  zmiana_stron: "role ukryte i ktoś może zmienić stronę w trakcie",
  negocjacje_i_handel: "na siebie, z handlem i umowami",
};

export interface Feature {
  id: string;
  name: string;
  group: "mechanics" | "luck" | "shape";
}

const features = (group: Feature["group"], list: [string, string][]): Feature[] =>
  list.map(([id, name]) => ({ id, name, group }));

export const FEATURES: Feature[] = [
  ...features("mechanics", [
    ["budowanie_silniczka_kombosow", "silniczek: zakupy wzmacniają kolejne ruchy"],
    ["draft_kart_lub_kosci", "wybieranie ze wspólnej puli"],
    ["zarzadzanie_reka", "karty na ręce: którą zagrać, którą trzymać"],
    ["budowanie_talii_lub_woreczka", "budowanie talii"],
    ["przydzielanie_robotnikow", "zajmowanie pól pionkami"],
    ["kontrola_terytorium", "walka o obszary"],
    ["dokladanie_kafelkow", "układanie kafelków"],
    ["ruch_i_eksploracja_mapy", "ruch po mapie"],
    ["licytacja", "licytacja"],
    ["programowanie_akcji", "planowanie ruchów z góry"],
  ]),
  ...features("luck", [
    ["kuszenie_losu", "kuszenie losu"],
    ["losowosc_wejsciowa", "los przed decyzją"],
    ["losowosc_wyjsciowa", "los po decyzji"],
    ["ukryta_informacja_blef", "ukryte informacje i blef"],
    ["jednoczesnosc_tur", "wszyscy ruszają naraz"],
  ]),
  ...features("shape", [
    ["negatywna_interakcja", "przeszkadzanie innym"],
    ["ekonomia_i_surowce", "surowce"],
    ["wyscig_do_celu", "wyścig do celu"],
    ["dedukcja_i_zagadka", "dedukcja"],
    ["asymetria_zasad", "różne role graczy"],
    ["rozwoj_postaci_lub_frakcji", "rozwój postaci"],
    ["narracja_i_fabula", "fabuła"],
    ["zlozonosc_zasad", "złożoność zasad"],
  ]),
];

export const LENGTHS: Record<string, string> = { short: "krótka (do 15 minut)", medium: "średnia (15–40 minut)", long: "długa" };

/** A known game from the optional atlas file, used as an example for the model. */
export interface KnownGame {
  name: string;
  decision: string;
  features: Record<string, number>;
  arrows: [string, string, string][];
}

export interface Brief {
  relation?: string;
  /** Only the sliders the user moved, 0.1 to 1. */
  features: Record<string, number>;
  length?: string;
  /** Setting of the game, in the user's words. */
  world?: string;
  /** Known games closest to the sliders. */
  similar?: { name: string; decision: string; arrows: [string, string, string][] }[];
}

export const MAX_WORLD = 500;
export const SIMILAR = 4;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The user's input as a Brief; null when nothing was ordered. Throws on a bad value. */
export function parseBrief(input: unknown): Brief | null {
  if (input === undefined || input === null) return null;
  if (!isObject(input)) throw new Error("brief: expected an object");
  const { relation, features: sliders = {}, length, world } = input;
  const brief: Brief = { features: {} };
  if (relation !== undefined && relation !== "") {
    if (typeof relation !== "string" || !Object.hasOwn(RELATIONS, relation)) throw new Error("brief.relation: unknown");
    brief.relation = relation;
  }
  if (!isObject(sliders)) throw new Error("brief.features: expected an object");
  for (const [id, weight] of Object.entries(sliders)) {
    if (!FEATURES.some((f) => f.id === id)) throw new Error(`brief.features.${id}: unknown`);
    if (typeof weight !== "number" || !(weight >= 0 && weight <= 1)) throw new Error(`brief.features.${id}: out of range`);
    if (weight > 0) brief.features[id] = weight;
  }
  if (length !== undefined && length !== "") {
    if (typeof length !== "string" || !Object.hasOwn(LENGTHS, length)) throw new Error("brief.length: unknown");
    brief.length = length;
  }
  if (world !== undefined && world !== "") {
    if (typeof world !== "string" || world.length > MAX_WORLD) throw new Error("brief.world: too long");
    if (world.trim()) brief.world = world.trim();
  }
  const ordered = brief.relation || brief.length || brief.world || Object.keys(brief.features).length;
  return ordered ? brief : null;
}

/** The atlas of known games; empty when the file is missing or unreadable. */
export function loadAtlas(file: string): KnownGame[] {
  try {
    const games = JSON.parse(readFileSync(file, "utf8")) as unknown;
    if (!Array.isArray(games)) return [];
    return games.filter(
      (g): g is KnownGame => isObject(g) && typeof g.name === "string" && isObject(g.features) && Array.isArray(g.arrows),
    );
  } catch {
    return [];
  }
}

/** The known games nearest to the ordered sliders. */
export function similarGames(brief: Brief, atlas: KnownGame[]): NonNullable<Brief["similar"]> {
  const wanted: Record<string, number> = { ...brief.features };
  const feature: Record<string, string> = { jeden_na_wszystkich: "asymetria_zasad", zmiana_stron: "ukryty_zdrajca", druzyny: "" };
  const relation = brief.relation ? (feature[brief.relation] ?? brief.relation) : "";
  if (relation) wanted[relation] ??= 0.9;
  if (!Object.keys(wanted).length) return [];
  const distance = (game: KnownGame): number =>
    [...new Set([...Object.keys(wanted), ...Object.keys(game.features)])].reduce(
      (sum, id) => sum + ((wanted[id] ?? 0) - (game.features[id] ?? 0)) ** 2,
      0,
    );
  return [...atlas]
    .sort((a, b) => distance(a) - distance(b))
    .slice(0, SIMILAR)
    .map(({ name, decision, arrows }) => ({ name, decision, arrows }));
}

/** The brief as a model reads it: Polish names next to the weights. */
export function describeBrief(brief: Brief): object {
  const name = (id: string): string => FEATURES.find((f) => f.id === id)?.name ?? RELATIONS[id] ?? id;
  return {
    ...(brief.relation ? { relation: RELATIONS[brief.relation] } : {}),
    features: Object.entries(brief.features)
      .sort((a, b) => b[1] - a[1])
      .map(([id, weight]) => ({ feature: name(id), weight })),
    ...(brief.length ? { length: LENGTHS[brief.length] } : {}),
    ...(brief.world ? { world: brief.world } : {}),
    ...(brief.similar?.length
      ? {
          similarGames: brief.similar.map((g) => ({
            name: g.name,
            keyDecision: g.decision,
            links: g.arrows.map(([from, verb, to]) => `${name(from)} ${verb} ${name(to)}`),
          })),
        }
      : {}),
  };
}
