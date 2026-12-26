// The game card: a structured description of a game, between natural language and code.
// It is the memory of the elicitation (no chat history), and its confirmed scenarios
// later become tests. Text values are written in Polish.

import type { Brief } from "./brief.js";

/** Where a value comes from. */
export type Source = "user" | "suggested" | "assumed" | "empty";

export interface Field<T> {
  /** Null exactly when the source is "empty". */
  value: T | null;
  source: Source;
}

export interface Component {
  name: string;
  details?: string;
}

export interface Action {
  name: string;
  rules: string;
}

export interface EdgeCase {
  situation: string;
  ruling: string;
}

export interface Scenario {
  id: string;
  name: string;
  given: string;
  when: string;
  then: string;
  /** The user agreed that this is how the game behaves. */
  confirmed: boolean;
  source: Exclude<Source, "empty">;
}

export interface FieldValues {
  title: string;
  summary: string;
  players: { min: number; max: number };
  components: Component[];
  setup: string[];
  turn: string[];
  actions: Action[];
  end: string;
  scoring: string;
  tieBreak: string;
  /** An empty list means the game has no hidden information. */
  hidden: string[];
  edgeCases: EdgeCase[];
}

export type FieldName = keyof FieldValues;
export type Fields = { [K in FieldName]: Field<FieldValues[K]> };

export interface GameCard {
  /** What the user ordered with the sliders; absent for a game described in words only. */
  brief?: Brief;
  fields: Fields;
  scenarios: Scenario[];
}

/** New information for a card: any subset of fields, and scenarios matched by id. */
export interface Answers {
  fields?: Partial<Fields>;
  scenarios?: Scenario[];
}

type Check = (value: unknown, path: string, errors: string[]) => void;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const text: Check = (value, path, errors) => {
  if (typeof value !== "string" || !value.trim()) errors.push(`${path}: expected a non-empty string`);
};

const flag: Check = (value, path, errors) => {
  if (typeof value !== "boolean") errors.push(`${path}: expected a boolean`);
};

const count: Check = (value, path, errors) => {
  if (!Number.isInteger(value) || (value as number) < 1) errors.push(`${path}: expected a positive integer`);
};

const list =
  (item: Check): Check =>
  (value, path, errors) => {
    if (!Array.isArray(value)) errors.push(`${path}: expected a list`);
    else value.forEach((v, i) => item(v, `${path}[${i}]`, errors));
  };

const record =
  (required: Record<string, Check>, optional: Record<string, Check> = {}): Check =>
  (value, path, errors) => {
    if (!isObject(value)) {
      errors.push(`${path}: expected an object`);
      return;
    }
    for (const [key, check] of Object.entries(required)) check(value[key], `${path}.${key}`, errors);
    for (const [key, v] of Object.entries(value)) {
      if (Object.hasOwn(optional, key)) optional[key]!(v, `${path}.${key}`, errors);
      else if (!Object.hasOwn(required, key)) errors.push(`${path}.${key}: unknown property`);
    }
  };

const players: Check = (value, path, errors) => {
  const before = errors.length;
  record({ min: count, max: count })(value, path, errors);
  const { min, max } = (value ?? {}) as { min: number; max: number };
  if (errors.length === before && min > max) errors.push(`${path}: min is greater than max`);
};

const VALUE_CHECKS: Record<FieldName, Check> = {
  title: text,
  summary: text,
  players,
  components: list(record({ name: text }, { details: text })),
  setup: list(text),
  turn: list(text),
  actions: list(record({ name: text, rules: text })),
  end: text,
  scoring: text,
  tieBreak: text,
  hidden: list(text),
  edgeCases: list(record({ situation: text, ruling: text })),
};

export const FIELD_NAMES = Object.keys(VALUE_CHECKS) as FieldName[];

const SOURCES: readonly unknown[] = ["user", "suggested", "assumed", "empty"];

function checkField(name: FieldName, field: unknown, errors: string[]): void {
  const path = `fields.${name}`;
  if (!isObject(field)) {
    errors.push(`${path}: expected an object`);
    return;
  }
  if (!SOURCES.includes(field.source)) errors.push(`${path}.source: unknown source`);
  else if (field.source === "empty") {
    if (field.value !== null) errors.push(`${path}.value: must be null when empty`);
  } else VALUE_CHECKS[name](field.value, `${path}.value`, errors);
}

const scenario = record({
  id: text,
  name: text,
  given: text,
  when: text,
  then: text,
  confirmed: flag,
  source: (value, path, errors) => {
    if (value === "empty" || !SOURCES.includes(value)) errors.push(`${path}: unknown source`);
  },
});

function checkScenarios(value: unknown, errors: string[]): void {
  list(scenario)(value, "scenarios", errors);
  if (!Array.isArray(value)) return;
  const ids = value.map((s) => (isObject(s) ? s.id : undefined));
  ids.forEach((id, i) => {
    if (id !== undefined && ids.indexOf(id) !== i) errors.push(`scenarios[${i}].id: duplicate id`);
  });
}

function checkShape(input: unknown, complete: boolean): string[] {
  if (!isObject(input)) return ["expected an object"];
  const errors: string[] = [];
  for (const key of Object.keys(input)) {
    if (key !== "fields" && key !== "scenarios" && !(complete && key === "brief")) errors.push(`${key}: unknown property`);
  }
  if (complete || input.fields !== undefined) {
    const fields = input.fields;
    if (!isObject(fields)) errors.push("fields: expected an object");
    else {
      for (const key of Object.keys(fields)) {
        if (!Object.hasOwn(VALUE_CHECKS, key)) errors.push(`fields.${key}: unknown field`);
      }
      for (const name of FIELD_NAMES) {
        if (complete || fields[name] !== undefined) checkField(name, fields[name], errors);
      }
    }
  }
  if (complete || input.scenarios !== undefined) checkScenarios(input.scenarios, errors);
  return errors;
}

/** Problems that make a value unusable as a card; an empty list means it is a GameCard. */
export const validateCard = (input: unknown): string[] => checkShape(input, true);

/** The same for Answers. Check model output with this before merging it. */
export const validateAnswers = (input: unknown): string[] => checkShape(input, false);

export function emptyCard(): GameCard {
  const fields = Object.fromEntries(FIELD_NAMES.map((name) => [name, { value: null, source: "empty" }]));
  return { fields: fields as unknown as Fields, scenarios: [] };
}

const RANK: Record<Source, number> = { empty: 0, assumed: 1, suggested: 2, user: 3 };

/** A confirmed scenario is as binding as the user's own words. */
const scenarioRank = (s: Scenario): number => (s.confirmed ? RANK.user : RANK[s.source]);

/**
 * Returns a new card with the answers applied. A value is replaced only by one from an
 * equal or stronger source (user > suggested > assumed), and "empty" never erases.
 * Lists are replaced as a whole. Only the user can confirm a scenario.
 */
export function mergeAnswers(card: GameCard, answers: Answers): GameCard {
  const merged = structuredClone(card);
  const fields = merged.fields as Record<FieldName, Field<unknown>>;
  for (const name of FIELD_NAMES) {
    const next = answers.fields?.[name];
    if (next && next.source !== "empty" && RANK[next.source] >= RANK[fields[name].source]) {
      fields[name] = structuredClone(next);
    }
  }
  for (const incoming of answers.scenarios ?? []) {
    const next = { ...incoming, confirmed: incoming.source === "user" && incoming.confirmed };
    const i = merged.scenarios.findIndex((s) => s.id === next.id);
    if (i < 0) merged.scenarios.push(next);
    else if (RANK[next.source] >= scenarioRank(merged.scenarios[i]!)) merged.scenarios[i] = next;
  }
  return merged;
}
