// The presentation of a generated game: the model names, colours and lays out what a
// real seat view holds. Its reply is data only (see docs/presentation.md): it passes
// the schema and fits the sampled views, or the page keeps the generic view.
import { readFileSync } from "node:fs";
import type { Meta } from "../core/types.js";
import { bundleSource } from "../gates/bundle.js";
import { NO_USAGE, type Usage } from "../llm/log.js";
import { LlmError, type Provider } from "../llm/provider.js";
import { checkPresentation, ICONS, type CardStyle, type Part, type Presentation, type Zone } from "../present/schema.js";
import { Sandbox } from "../sandbox/sandbox.js";

/** Random moves played to see more of the view than the opening has. */
const SAMPLE_MOVES = 40;
const SAMPLE_EVERY = 4;
const MAX_SAMPLE_OPTIONS = 12;
const SEED = 1;

export interface Sample {
  /** What seat 0 saw, from the opening to the latest move played. */
  views: unknown[];
  /** Moves of different kinds, for the fields a click can match. */
  options: unknown[];
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Plays a short game in the sandbox. The same source always gives the same sample. */
export async function sampleGame(source: string, players: number): Promise<Sample> {
  const sandbox = new Sandbox(await bundleSource(source));
  let state = await sandbox.create(players, SEED);
  const views: unknown[] = [];
  const kinds = new Map<string, unknown>();
  for (let moves = 0; ; moves++) {
    const pending = await sandbox.pending(state);
    const last = !pending || moves >= SAMPLE_MOVES;
    if (last || moves % SAMPLE_EVERY === 0) views.push(await sandbox.view(state, 0));
    for (const option of pending?.options ?? []) {
      const kind = isObject(option) ? `${String(option.type)} ${Object.keys(option).sort().join(" ")}` : typeof option;
      if (kinds.size < MAX_SAMPLE_OPTIONS && !kinds.has(kind)) kinds.set(kind, option);
    }
    if (last) return { views, options: [...kinds.values()] };
    state = await sandbox.apply(state, (moves * 7) % pending.options.length);
  }
}

/** Why a zone does not fit the data found under its key, or null. */
function misfit(part: Part, value: unknown, style: CardStyle | undefined): string | null {
  const cards = (list: unknown[]): string | null => {
    if (!list.every(isObject)) return "expected card objects";
    return list.length && !list.some((card) => Object.hasOwn(card, style!.id)) ? `no card has the key "${style!.id}"` : null;
  };
  switch (part.type) {
    case "value":
      return null;
    case "tokens":
      return isObject(value) && Object.values(value).every((n) => typeof n === "number") ? null : "expected an object of counts";
    case "cards":
      return Array.isArray(value) ? cards(value) : "expected a list of cards";
    case "rows":
      return Array.isArray(value) && value.every(Array.isArray) ? cards(value.flat()) : "expected a list of rows of cards";
    case "piles":
      return typeof value === "object" ? null : "expected a list or an object of counts";
  }
}

/** Problems of a schema-valid presentation compared with what seats really see. */
function checkAgainst(presentation: Presentation, views: unknown[]): string[] {
  const errors = new Set<string>();

  /** `counts` hides its key from the rest of the view, so it has to be the deck sizes. */
  const checkCounts = (zone: Part, holder: Record<string, unknown>, where: string): void => {
    if (zone.type !== "rows" || !zone.counts) return;
    const counts = holder[zone.counts];
    const rows = holder[zone.key];
    const fits = Array.isArray(counts) && counts.every((n) => typeof n === "number") && Array.isArray(rows) && counts.length === rows.length;
    if (!fits) errors.add(`zone "${where}" (rows): "${zone.counts}" is not a list with one deck size per row`);
  };

  const check = (zone: Zone, holders: unknown[], path: string): void => {
    const where = `${path}${zone.key}`;
    const values = holders.flatMap((h) => (isObject(h) && Object.hasOwn(h, zone.key) ? [h[zone.key]] : []));
    if (!values.length) return void errors.add(`zone "${where}": the view has no such key`);
    if (zone.type !== "players") {
      for (const h of holders) if (isObject(h) && Array.isArray(h[zone.key])) checkCounts(zone, h, where);
    }
    // A key may be null in some states; it only has to fit where it holds something.
    for (const value of values.filter((v) => v !== null)) {
      if (zone.type !== "players") {
        const style = "card" in zone ? presentation.cards[zone.card] : undefined;
        const problem = misfit(zone, value, style);
        if (problem) errors.add(`zone "${where}" (${zone.type}): ${problem}`);
      } else if (!Array.isArray(value) || !value.every(isObject)) {
        errors.add(`zone "${where}" (players): expected a list with one object per seat`);
      }
    }
    if (zone.type === "players") {
      const players = values.flatMap((v) => (Array.isArray(v) ? v : []));
      for (const part of zone.parts) check(part, players, `${where}.`);
    }
  };

  for (const zone of presentation.zones) check(zone, views, "");
  if (!presentation.zones.length) errors.add("zones: empty");
  return [...errors];
}

export interface PresentRequest {
  /** The id of the game in the lobby. */
  gameId: string;
  source: string;
  meta: Meta;
  /** The design card, when it is still there: it names the theme. */
  card?: object;
}

export interface PresentResult {
  /** Null when the page should keep the generic view. */
  presentation: Presentation | null;
  usage: Usage;
}

// Resolved from dist/src/generate/.
const prompt = (): string =>
  readFileSync(new URL("../../../prompts/presentation.md", import.meta.url), "utf8").replace("{{icons}}", () => ICONS.join(", "));

/** Asks for a presentation, once more if the reply does not fit. Never throws. */
export async function presentGame(provider: Provider, { gameId, source, meta, card }: PresentRequest): Promise<PresentResult> {
  const usage: Usage = { ...NO_USAGE };
  const spend = (spent: Usage): void => {
    usage.inputTokens += spent.inputTokens;
    usage.cachedInputTokens += spent.cachedInputTokens;
    usage.outputTokens += spent.outputTokens;
  };

  try {
    const { views, options } = await sampleGame(source, meta.players.min);
    const input = {
      game: { title: meta.title, description: meta.description, ...(card ? { card } : {}) },
      views: [views[0], views.at(-1)],
      moves: options,
    };
    const expect = (value: unknown): Presentation => {
      if (!isObject(value)) throw new Error("expected a JSON object");
      const candidate: unknown = { ...value, version: 1, game: gameId };
      let errors = checkPresentation(candidate);
      if (!errors.length) errors = checkAgainst(candidate as Presentation, views);
      if (errors.length) throw new Error(errors.slice(0, 10).join("; "));
      const { symbols, cards } = candidate as Presentation;
      // A generated game has no picture files, so a named one would only be a broken image.
      for (const style of [...Object.values(symbols), ...Object.values(cards)]) delete style.art;
      return candidate as Presentation;
    };

    let rejected: string | undefined;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const reply = await provider.complete({
          system: prompt(),
          input: JSON.stringify(rejected ? { ...input, previousReplyRejected: rejected } : input),
          purpose: "presentation",
          expect,
        });
        spend(reply.usage);
        return { presentation: reply.value, usage };
      } catch (error) {
        if (!(error instanceof LlmError)) throw error;
        spend(error.usage);
        console.error(`no presentation for ${gameId}: ${error.message}`);
        if (error.kind !== "bad_reply") break;
        rejected = error.message;
      }
    }
  } catch (error) {
    console.error(error);
  }
  return { presentation: null, usage };
}
