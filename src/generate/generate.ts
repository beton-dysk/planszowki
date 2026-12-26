// The generator: from a completed card it has a model write one rules module and one
// test per confirmed scenario, runs the gates and has the model repair what fails.
// Generated code is only text here: it goes to the gates, the parser and the model.
//
// Repairs are cheap: they get the violated rule, the failing test and the offending
// function only. After `maxRepairs` of them comes one full rewrite, then giving up.
import { readFileSync } from "node:fs";
import { describeBrief } from "../elicit/brief.js";
import type { GameCard, Scenario } from "../elicit/card.js";
import { runBot, type BotOptions, type BotReport } from "../gates/bot.js";
import { runGates, type Gate, type GateFailure, type GateOptions } from "../gates/run.js";
import { runScenarios, type ScenarioOptions, type ScenarioSource } from "../gates/scenarios.js";
import { checkTypes, type TypesOptions } from "../gates/types.js";
import type { Meta } from "../core/types.js";
import { NO_USAGE, type Usage } from "../llm/log.js";
import { LlmError, type LlmErrorKind, type Provider } from "../llm/provider.js";
import { locate, splice, type Target } from "./snippets.js";

export const MAX_REPAIRS = 4;

/** `games` is the gate with random games: invariants, hidden info and determinism. */
export type Stage = "write" | "types" | "games" | "tests" | "scenarios" | "bot" | "repair" | "rewrite";

export interface Progress {
  stage: Stage;
  status: "start" | "ok" | "failed";
  /** Which version of the rules this is, from 1. */
  attempt: number;
  /** Spent so far. */
  usage: Usage;
  /** For a failure: the gate that found it and what it said. */
  gate?: Gate | "types";
  message?: string;
}

/** The gates that run a game or the compiler. They can block their thread or hang. */
export interface GateRunners {
  runGates: typeof runGates;
  runScenarios: typeof runScenarios;
  runBot: typeof runBot;
  checkTypes: typeof checkTypes;
  locate: typeof locate;
}

export interface GenerateOptions {
  /** Where the gates run; by default on the calling thread. */
  runners?: GateRunners;
  /** Repair calls before the full rewrite. */
  maxRepairs?: number;
  onProgress?: (progress: Progress) => void;
  types?: TypesOptions;
  gates?: GateOptions;
  scenarios?: ScenarioOptions;
  bot?: BotOptions;
}

interface Totals {
  /** Versions of the rules that went through the gates. */
  attempts: number;
  repairs: number;
  rewrites: number;
  /** Model calls, failed ones included. */
  calls: number;
  usage: Usage;
}

export type GenerateResult = Totals &
  (
    | { ok: true; source: string; tests: ScenarioSource[]; script: string; meta: Meta; bot: BotReport }
    /** `reason` is Polish, for the user. `source` is the last version, if there is one. */
    | { ok: false; reason: string; failure: Failure | null; source: string | null }
  );

export interface Failure {
  stage: "types" | "games" | "scenarios" | "bot";
  gate: Gate | "types";
  message: string;
  players: number | null;
  seed: number | null;
  /** The rules function at fault, when known. */
  fn: string | null;
  /** The id of the failing scenario. */
  scenario: string | null;
}

// Resolved from dist/src/generate/.
const file = (path: string): string => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");

const prompt = (name: "generate" | "repair" | "scenario-tests"): string =>
  file(`prompts/${name}.md`).replace("{{contract}}", () => file("src/core/types.ts"));

const LLM_REASONS: Record<LlmErrorKind, string> = {
  unavailable: "Wybrany dostawca modelu nie jest skonfigurowany.",
  timeout: "Model nie odpowiedział na czas.",
  failed: "Wywołanie modelu nie powiodło się.",
  bad_reply: "Model odpowiedział w złym formacie.",
};

const STAGE_REASONS: Record<Failure["stage"], string> = {
  types: "kod nie przechodzi sprawdzenia typów",
  games: "w losowych partiach gra łamie swoje zasady",
  scenarios: "gra nie zachowuje się jak w potwierdzonym scenariuszu",
  bot: "w partiach próbnych gra się nie kończy albo zawsze wygrywa to samo miejsce",
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

function expectSource(value: unknown): string {
  if (isObject(value) && isText(value.source)) return value.source;
  throw new Error('expected {"source": "..."}');
}

/** One test for each of the scenarios, in their order. */
function expectTests(value: unknown, scenarios: readonly Scenario[]): ScenarioSource[] {
  const tests: unknown[] = isObject(value) && Array.isArray(value.tests) ? value.tests : [];
  return scenarios.map(({ id }) => {
    const found = tests.find((t) => isObject(t) && t.id === id);
    if (!isObject(found) || !isText(found.source)) throw new Error(`no test for the scenario "${id}"`);
    return { id, source: found.source };
  });
}

interface Fix {
  code?: string;
  helpers?: string;
  test?: string;
}

function expectFix(value: unknown): Fix {
  if (isObject(value)) {
    const fix: Fix = {};
    for (const key of ["code", "helpers", "test"] as const) if (isText(value[key])) fix[key] = value[key];
    if (fix.code || fix.test) return fix;
  }
  throw new Error('expected "code" or "test"');
}

const fromGate = (stage: Failure["stage"], found: GateFailure, scenario: string | null = null): Failure => ({
  stage,
  gate: found.gate,
  message: found.message,
  players: found.players,
  seed: found.seed,
  fn: found.fn,
  scenario,
});

/** Where a repair should look, best guess first. */
function targets(failure: Failure): Target[] {
  // A test that does not compile: its line numbers say nothing about the rules.
  if (failure.gate === "bundle" && failure.scenario) return [];
  if (failure.stage === "types" || failure.gate === "bundle") {
    const line = /(?:^|: )line (\d+):/.exec(failure.message)?.[1];
    return line ? [Number(line)] : [];
  }
  if (failure.fn) return [failure.fn];
  // A wrong result with no function to blame is in the steps of the game.
  return failure.stage === "scenarios" || failure.stage === "bot" ? ["frames"] : [];
}

export async function generateGame(
  provider: Provider,
  card: GameCard,
  {
    maxRepairs = MAX_REPAIRS,
    onProgress,
    types: typeOptions,
    gates,
    scenarios: scenarioOptions,
    bot,
    runners = { runGates, runScenarios, runBot, checkTypes, locate },
  }: GenerateOptions = {},
): Promise<GenerateResult> {
  const totals: Totals = { attempts: 0, repairs: 0, rewrites: 0, calls: 0, usage: { ...NO_USAGE } };
  const report = (stage: Stage, status: Progress["status"], detail: Pick<Progress, "gate" | "message"> = {}) =>
    onProgress?.({ stage, status, attempt: Math.max(1, totals.attempts), usage: { ...totals.usage }, ...detail });

  const spend = (usage: Usage): void => {
    totals.usage.inputTokens += usage.inputTokens;
    totals.usage.cachedInputTokens += usage.cachedInputTokens;
    totals.usage.outputTokens += usage.outputTokens;
  };

  async function ask<T>(purpose: string, system: string, input: object, expect: (value: unknown) => T): Promise<T> {
    totals.calls++;
    try {
      const result = await provider.complete({ system, input: JSON.stringify(input), purpose, expect });
      spend(result.usage);
      return result.value;
    } catch (error) {
      if (error instanceof LlmError) spend(error.usage);
      throw error;
    }
  }

  /** For the calls that write from scratch: a malformed reply is asked for once more. */
  async function write<T>(purpose: string, system: string, input: object, expect: (value: unknown) => T): Promise<T> {
    try {
      return await ask(purpose, system, input, expect);
    } catch (error) {
      if (!(error instanceof LlmError && error.kind === "bad_reply")) throw error;
      return ask(purpose, system, { ...input, previousReplyRejected: error.message }, expect);
    }
  }

  const confirmed = card.scenarios.filter((s) => s.confirmed);
  const rules = Object.fromEntries(Object.entries(card.fields).map(([name, field]) => [name, field.value]));
  const described = confirmed.map(({ id, name, given, when, then }) => ({ id, name, given, when, then }));
  const gameCard = { ...rules, scenarios: described, ...(card.brief ? { brief: describeBrief(card.brief) } : {}) };

  let source: string | null = null;
  let tests: ScenarioSource[] | null = null;
  let failure: Failure | null = null;

  const giveUp = (reason: string): GenerateResult => ({ ok: false, reason, failure, source, ...totals });
  if (!confirmed.length) return giveUp("Karta gry nie ma żadnego potwierdzonego scenariusza.");

  async function writeRules(stage: "write" | "rewrite"): Promise<void> {
    report(stage, "start");
    const input = failure
      ? { card: gameCard, previousAttemptFailed: { gate: failure.gate, message: failure.message } }
      : { card: gameCard };
    source = await write(stage, prompt("generate"), input, expectSource);
    // A new module may name its data differently, so its tests are written anew.
    tests = null;
    report(stage, "ok");
  }

  /** Runs the gates in order and returns the first failure, or the finished game. */
  async function check(code: string) {
    const failed = (found: Failure) => {
      report(found.stage, "failed", { gate: found.gate, message: found.message });
      return { ok: false as const, failure: found };
    };
    totals.attempts++;

    report("types", "start");
    const lines = await runners.checkTypes(code, typeOptions);
    if (lines.length) {
      const message = lines.join("\n");
      return failed({ stage: "types", gate: "types", message, players: null, seed: null, fn: null, scenario: null });
    }
    report("types", "ok");

    report("games", "start");
    const played = await runners.runGates(code, gates);
    if (!played.ok) return failed(fromGate("games", played.failure));
    report("games", "ok");

    if (!tests) {
      report("tests", "start");
      const input = { card: rules, scenarios: described, rules: code };
      tests = await write("tests", prompt("scenario-tests"), input, (value) => expectTests(value, confirmed));
      report("tests", "ok");
    }

    report("scenarios", "start");
    const tested = await runners.runScenarios(code, tests, scenarioOptions);
    if (!tested.ok) {
      const id = tests.find((t) => tested.failure.message.startsWith(`scenario ${t.id}: `))?.id ?? null;
      return failed(fromGate("scenarios", tested.failure, id));
    }
    report("scenarios", "ok");

    report("bot", "start");
    const matches = await runners.runBot(code, bot);
    if (!matches.ok) return failed(fromGate("bot", matches.failure));
    report("bot", "ok");
    return { ok: true as const, source: code, tests, script: played.script, meta: played.meta, bot: matches.report };
  }

  /** One repair call. False when there is nothing it could be applied to. */
  async function repair(found: Failure): Promise<boolean> {
    const current = source!;
    const test = tests?.find((t) => t.id === found.scenario);
    const { snippet, types } = await runners.locate(current, targets(found), typeOptions);
    if (!snippet && !test) return false;

    totals.repairs++;
    report("repair", "start", { gate: found.gate, message: found.message });
    const input = {
      violated: { gate: found.gate, message: found.message, function: found.fn, players: found.players },
      ...(test ? { scenario: described.find((s) => s.id === test.id), test: test.source } : {}),
      types,
      ...(snippet ? { code: snippet.code } : {}),
    };
    let fix: Fix;
    try {
      fix = await ask("repair", prompt("repair"), input, expectFix);
    } catch (error) {
      if (!(error instanceof LlmError && error.kind === "bad_reply")) throw error;
      // The call is spent; the next one gets the same question.
      report("repair", "failed", { message: error.message });
      return true;
    }
    if (snippet && fix.code) source = splice(current, snippet, fix.code, fix.helpers);
    if (test && fix.test) tests = tests!.map((t) => (t === test ? { id: t.id, source: fix.test! } : t));
    report("repair", "ok");
    return true;
  }

  try {
    await writeRules("write");
    for (;;) {
      const result = await check(source!);
      if (result.ok) {
        const { ok, ...game } = result;
        return { ok, ...game, ...totals };
      }
      failure = result.failure;
      if (totals.rewrites) break;
      if (totals.repairs < maxRepairs && (await repair(failure))) continue;
      totals.rewrites++;
      await writeRules("rewrite");
    }
  } catch (error) {
    // By name: from a worker thread the error arrives without its class.
    if (error instanceof Error && error.name === "TypeCheckTimeout") {
      report("types", "failed", { gate: "types", message: error.message });
      return giveUp("Nie udało się utworzyć gry: sprawdzanie typów kodu nie skończyło się na czas. Spróbuj ponownie.");
    }
    if (!(error instanceof LlmError)) throw error;
    return giveUp(`Nie udało się utworzyć gry. ${LLM_REASONS[error.kind]}`);
  }

  const scenario = confirmed.find((s) => s.id === failure!.scenario);
  const what = scenario ? `${STAGE_REASONS[failure.stage]} „${scenario.name}”` : STAGE_REASONS[failure.stage];
  return giveUp(
    `Nie udało się utworzyć gry: ${what}. Liczba prób naprawy: ${totals.repairs}, napisanie od nowa też nie pomogło.`,
  );
}
