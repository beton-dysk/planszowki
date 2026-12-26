// The interview: a Polish description becomes a game card, rounds of questions fill
// its gaps, and play scenarios are then confirmed or corrected by the user. The card
// is the only memory: each model call gets a short instruction, the card and the last
// answers, never a chat history. The caller keeps the card between steps.
import { readFileSync } from "node:fs";
import type { Provider } from "../llm/provider.js";
import { LlmError } from "../llm/provider.js";
import { describeBrief, type Brief } from "./brief.js";
import { emptyCard, mergeAnswers, validateAnswers } from "./card.js";
import type { Answers, FieldName, GameCard, Scenario } from "./card.js";
import { findGaps, loadChecklist } from "./checklist.js";
import type { Gap } from "./checklist.js";

export const MAX_QUESTIONS = 5;

export interface Question {
  field: FieldName;
  text: string;
  options: string[];
  /** One of the options; used when the user leaves the answer blank. */
  default: string;
}

export interface QuestionAnswer {
  question: Question;
  /** An option or the user's own words. Blank accepts the default. */
  answer: string;
}

export interface Verdict {
  /** Scenario id. */
  id: string;
  /** What is wrong, in the user's words. Without it the scenario is confirmed. */
  correction?: string;
}

/** What the user has to do next. */
export type Step =
  | { kind: "questions"; card: GameCard; questions: Question[] }
  | { kind: "scenarios"; card: GameCard; scenarios: Scenario[] }
  | { kind: "done"; card: GameCard };

type Prompt = "draft" | "questions" | "scenarios";

// Resolved from dist/src/elicit/.
const prompt = (name: Prompt): string =>
  readFileSync(new URL(`../../../prompts/${name}.md`, import.meta.url), "utf8");

/** One model call, repeated once if the reply is not valid JSON of the expected shape. */
async function ask<T>(provider: Provider, name: Prompt, input: object, expect: (value: unknown) => T): Promise<T> {
  const request = { system: prompt(name), purpose: name, expect };
  try {
    return (await provider.complete({ ...request, input: JSON.stringify(input) })).value;
  } catch (error) {
    if (!(error instanceof LlmError && error.kind === "bad_reply")) throw error;
    const retry = { ...input, previousReplyRejected: error.message };
    return (await provider.complete({ ...request, input: JSON.stringify(retry) })).value;
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

/**
 * A model reply as Answers; throws with the problems if it does not fit. An empty list
 * where the checklist wants items is dropped: stored as the user's value, it would
 * outrank a later accepted default and the same question would come back forever.
 */
function checked(value: { fields?: unknown; scenarios?: unknown }): Answers {
  const errors = validateAnswers(value);
  if (errors.length) throw new Error(errors.slice(0, 10).join("; "));
  const answers = structuredClone(value) as Answers;
  for (const rule of loadChecklist()) {
    if (rule.check !== "minItems") continue;
    const list = answers.fields?.[rule.field]?.value;
    if (Array.isArray(list) && !list.length) delete answers.fields![rule.field];
  }
  return answers;
}

/** Gaps that questions can fill; scenarios have their own step. */
const fieldGaps = (card: GameCard): Gap[] => findGaps(card).filter((gap) => gap.field !== "scenarios");

function toQuestion(value: unknown): Question {
  if (isObject(value)) {
    const { field, text, options, default: preset } = value;
    if (isText(field) && isText(text) && Array.isArray(options) && options.every(isText) && isText(preset)) {
      if (options.includes(preset)) return { field: field as FieldName, text, options, default: preset };
    }
  }
  throw new Error("each question needs field, text, options and a default that is one of the options");
}

/** The order, when there is one, as part of a model input. */
const order = (card: GameCard): { brief?: object } => (card.brief ? { brief: describeBrief(card.brief) } : {});

/** Applies the last answers to the card and asks about what is still missing. */
function questionRound(provider: Provider, card: GameCard, answers: QuestionAnswer[]) {
  const input = {
    ...order(card),
    card: card.fields,
    answers: answers.map(({ question, answer }) =>
      answer.trim()
        ? { field: question.field, question: question.text, answer }
        : { field: question.field, question: question.text, answer: question.default, byDefault: true },
    ),
    gaps: fieldGaps(card).map(({ field, hint }) => ({ field, hint })),
  };
  return ask(provider, "questions", input, (value) => {
    if (!isObject(value) || !Array.isArray(value.questions)) throw new Error("expected fields and a questions list");
    const merged = mergeAnswers(card, checked({ fields: value.fields ?? {} }));
    const order = fieldGaps(merged).map((gap) => gap.field);
    const questions = value.questions
      .map(toQuestion)
      .filter((q) => order.includes(q.field))
      .sort((a, b) => order.indexOf(a.field) - order.indexOf(b.field))
      .slice(0, MAX_QUESTIONS);
    if (order.length && !questions.length) throw new Error(`no question about the missing fields: ${order.join(", ")}`);
    return { card: merged, questions };
  });
}

/**
 * Model-written scenarios. New ones are suggestions with fresh ids; corrected ones
 * keep their id and carry the user's authority, but still wait for a confirmation.
 */
function writeScenarios(provider: Provider, card: GameCard, corrections: Verdict[]): Promise<GameCard> {
  const source = corrections.length ? "user" : "suggested";
  const wanted = new Set(corrections.map((c) => c.id));
  const known = new Set(card.scenarios.map((s) => s.id));
  const input = { ...order(card), card: card.fields, scenarios: card.scenarios, ...(corrections.length ? { corrections } : {}) };
  return ask(provider, "scenarios", input, (value) => {
    if (!isObject(value) || !Array.isArray(value.scenarios) || !value.scenarios.every(isObject)) {
      throw new Error("expected a scenarios list");
    }
    const scenarios = value.scenarios.map((s) => ({ ...s, source, confirmed: false }));
    const answers = checked({ fields: corrections.length ? (value.fields ?? {}) : {}, scenarios });
    const ids = answers.scenarios!.map((s) => s.id);
    if (corrections.length) {
      if (ids.length !== wanted.size || !ids.every((id) => wanted.has(id))) {
        throw new Error(`expected exactly the corrected scenarios: ${[...wanted].join(", ")}`);
      }
    } else if (!ids.length || ids.some((id) => known.has(id))) {
      throw new Error("expected new scenarios with unused ids");
    }
    return mergeAnswers(card, answers);
  });
}

async function scenarioStep(provider: Provider, card: GameCard): Promise<Step> {
  const open = (c: GameCard): Scenario[] => c.scenarios.filter((s) => !s.confirmed);
  if (open(card).length) return { kind: "scenarios", card, scenarios: open(card) };
  const needed = Math.max(0, ...loadChecklist().map((r) => (r.check === "confirmedScenarios" ? r.min : 0)));
  if (card.scenarios.length >= needed) return { kind: "done", card };
  const next = await writeScenarios(provider, card, []);
  return { kind: "scenarios", card: next, scenarios: open(next) };
}

/** The next step for a stored card, e.g. after an interrupted interview. */
export async function nextStep(provider: Provider, card: GameCard, answers: QuestionAnswer[] = []): Promise<Step> {
  if (answers.length || fieldGaps(card).length) {
    const round = await questionRound(provider, card, answers);
    if (round.questions.length) return { kind: "questions", ...round };
    return scenarioStep(provider, round.card);
  }
  return scenarioStep(provider, card);
}

/** First step: drafts a card from the user's description. */
export async function startInterview(provider: Provider, description: string, brief?: Brief | null): Promise<Step> {
  const start: GameCard = brief ? { ...emptyCard(), brief } : emptyCard();
  const card = await ask(provider, "draft", { description, ...order(start) }, (value) => {
    if (!isObject(value) || !isObject(value.fields)) throw new Error("expected fields");
    return mergeAnswers(start, checked({ fields: value.fields }));
  });
  return nextStep(provider, card);
}

/** Confirms scenarios as they are and has the corrected ones rewritten. */
export async function reviewScenarios(provider: Provider, card: GameCard, verdicts: Verdict[]): Promise<Step> {
  const confirmed: Scenario[] = [];
  const corrections: Verdict[] = [];
  for (const { id, correction } of verdicts) {
    const scenario = card.scenarios.find((s) => s.id === id);
    if (!scenario) throw new Error(`unknown scenario: ${id}`);
    if (correction?.trim()) corrections.push({ id, correction });
    else confirmed.push({ ...scenario, source: "user", confirmed: true });
  }
  let next = mergeAnswers(card, { scenarios: confirmed });
  if (corrections.length) next = await writeScenarios(provider, next, corrections);
  return nextStep(provider, next);
}
