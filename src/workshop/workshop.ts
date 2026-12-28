// The way from sliders to a playable game, as the skill describes it: an order, a rule
// card the user corrects in plain words, examples written from the card, an engine, and
// the checker with repairs. A game that did not pass is kept and says what is wrong.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describeBrief, type Brief } from "../elicit/brief.js";
import { LlmError, type Provider } from "../llm/provider.js";
import { ART_NAME, MAX_SVG, readArt } from "../card-games.js";
import type { CheckInput, Checker, CheckReport } from "./check.js";
import type { Painter } from "./graphics.js";

export const MAX_REPAIRS = 6;
export const MAX_DRAWING_REPAIRS = 3;

export interface Example {
  id: string;
  zasada: string;
  [key: string]: unknown;
}

export interface Outcome {
  passed: boolean;
  /** Examples that agree completely, partly and not at all. */
  full: number;
  partial: number;
  none: number;
  /** Agreement per kind of check, as sprawdz.mjs groups them. */
  kinds: { kind: string; ok: number; of: number }[];
  /** What is still wrong, in the order to fix it. */
  problems: string[];
  repairs: number;
  /** Examples the model changed because they contradicted the card. */
  changedExamples: string[];
}

export interface Job {
  id: string;
  createdAt: string;
  updatedAt: string;
  brief: Brief | null;
  description: string;
  /** Folder of the game, under `<data>/gry`. */
  game: string;
  card: string | null;
  /** "card": waiting for the user. "built": a table exists. */
  phase: "new" | "card" | "building" | "built";
  log: string[];
  result: Outcome | null;
  error: string | null;
  tokens: { calls: number; inputTokens: number; outputTokens: number };
}

type Task = "card" | "examples" | "engine" | "fix" | "widok";

const WEIGHTS: Record<string, number> = { blokuje: 3, zmienia_wynik: 2, drobne: 1 };
const KINDS = ["umowa", "ruchy", "skutek", "punktacja", "koniec", "wiedza"];

/** The skill's sample game nearest to the order. */
export function sampleFor(brief: Brief | null): string {
  if (brief?.relation === "jeden_na_wszystkich") return "nocna-zmiana";
  if (brief?.relation === "zmiana_stron") return "arka";
  if (brief?.relation === "ukryty_zdrajca") return "krzywy-most";
  if (brief?.relation === "pelna_kooperacja") return "grobla";
  return "targ";
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const fail = (message: string): never => {
  throw new Error(message);
};

export function expectCard(value: unknown): string {
  const card = isObject(value) && typeof value.card === "string" ? value.card.trim() : fail("expected a card");
  for (const section of ["## Strony", "## Zasady", "## Liczby", "## Koniec i punkty"]) {
    if (!card.includes(`\n${section}`)) fail(`the card has no section "${section}"`);
  }
  if (!card.startsWith("# ")) fail("the card starts with `# Title`");
  if (!/^### `[a-z0-9_]+`/m.test(card)) fail("the card has no rule headings");
  return card + "\n";
}

export function expectExamples(value: unknown): Example[] {
  const list = isObject(value) && Array.isArray(value.examples) ? value.examples : fail("expected examples");
  if (!list.length || list.length > 40) fail("expected 1 to 40 examples");
  for (const e of list) if (!isObject(e) || typeof e.id !== "string" || typeof e.zasada !== "string") fail("each example needs id and zasada");
  return list as Example[];
}

export function expectSource(value: unknown): string {
  const source = isObject(value) && typeof value.source === "string" ? value.source : fail("expected source");
  if (!/^export default /m.test(source)) fail("the file needs `export default`");
  if (/^\s*import\s/m.test(source)) fail("the file must not import anything");
  if (source.length > 80_000) fail("the file is too large");
  return source;
}

type Fix = { source: string } | { example: Example; why: string };

export function expectFix(value: unknown): Fix {
  if (isObject(value) && value.example !== undefined) {
    const example = expectExamples({ examples: [value.example] })[0]!;
    return { example, why: typeof value.why === "string" ? value.why : "" };
  }
  return { source: expectSource(value) };
}

const passedAll = (report: CheckReport): boolean =>
  !report.umowa.length && !report.niezgodnosci.length && report.przyklady.every((e) => e.wynik === 1);

/** Higher is better: the contract first, then card and engine, then the examples. */
const score = (report: CheckReport): number =>
  -1000 * report.umowa.length -
  100 * report.niezgodnosci.length +
  report.przyklady.reduce((sum, e) => sum + e.wynik, 0);

/** Failing examples in the order sprawdz.mjs asks to fix them. */
const failing = (report: CheckReport) =>
  report.przyklady
    .filter((e) => e.wynik < 1)
    .sort(
      (a, b) =>
        (WEIGHTS[b.waga] ?? 0) - (WEIGHTS[a.waga] ?? 0) ||
        KINDS.indexOf(a.bledy[0]?.kat ?? "") - KINDS.indexOf(b.bledy[0]?.kat ?? "") ||
        a.wynik - b.wynik,
    );

export function outcome(report: CheckReport, repairs: number, changedExamples: string[]): Outcome {
  const examples = report.przyklady;
  const kinds = KINDS.map((kind) => {
    const all = examples.flatMap((e) => e.W).filter((w) => w.kat === kind);
    return { kind, ok: all.filter((w) => w.ok).length, of: all.length };
  }).filter((k) => k.of);
  return {
    passed: passedAll(report),
    full: examples.filter((e) => e.wynik === 1).length,
    partial: examples.filter((e) => e.wynik > 0 && e.wynik < 1).length,
    none: examples.filter((e) => e.wynik === 0).length,
    kinds,
    problems: [
      ...report.umowa.map((u) => `${u.co} (${u.ile} razy): ${u.tresc}`),
      ...report.niezgodnosci,
      ...failing(report).map((e) => `${e.zasada} / ${e.id}: ${e.bledy.slice(0, 2).map((b) => b.tresc).join("; ")}`),
      ...(report.martwe.length ? [`zasady, które nie zadziałały ani razu w losowych partiach: ${report.martwe.join(", ")}`] : []),
    ],
    repairs,
    changedExamples,
  };
}

export interface Picture {
  widok: string;
  grafika: Record<string, string>;
}

export function expectPicture(value: unknown): Picture {
  const widok = isObject(value) && typeof value.widok === "string" ? value.widok : fail("expected widok");
  if (!/^export default /m.test(widok)) fail("the module needs `export default`");
  const art = (value as Record<string, unknown>).grafika ?? {};
  if (!isObject(art)) fail("grafika: expected an object of SVG strings");
  const grafika = art as Record<string, unknown>;
  for (const [name, svg] of Object.entries(grafika)) {
    if (!ART_NAME.test(name) || typeof svg !== "string" || !svg.trimStart().startsWith("<svg") || svg.length > MAX_SVG) {
      fail(`grafika.${name}: expected a short SVG with a name of small letters`);
    }
  }
  return { widok, grafika: grafika as Record<string, string> };
}

export interface WorkshopOptions {
  dataDir: string;
  check: Checker;
  paint: Painter;
  /** Saves the job after every step, so the page can follow. */
  save: (job: Job) => void;
}

export class Workshop {
  readonly #options: WorkshopOptions;

  constructor(options: WorkshopOptions) {
    this.#options = options;
  }

  folder(job: Job): string {
    return join(this.#options.dataDir, "gry", job.game);
  }

  #read(...path: string[]): string {
    return readFileSync(join(this.#options.dataDir, "skill", ...path), "utf8");
  }

  #system(name: Task, brief: Brief | null): string {
    // Resolved from dist/src/workshop/.
    const own = readFileSync(new URL(`../../../prompts/${name}.md`, import.meta.url), "utf8");
    const sample = sampleFor(brief);
    const file = (f: string): string => `\n\n--- ${f} (wzór: ${sample}) ---\n${this.#read("assets", "gry", sample, f)}`;
    const doc = (...path: string[]): string => `\n\n--- ${path.at(-1)} ---\n${this.#read(...path)}`;
    if (name === "widok") return own;
    if (name === "card") return own + doc("SKILL.md") + doc("references", "strony.md") + file("karta.md");
    const contract = doc("references", "umowa.md");
    if (name === "examples") return own + contract + file("karta.md") + file("przyklady.json");
    return own + contract + file("karta.md") + file("gra.mjs");
  }

  async #ask<T>(job: Job, provider: Provider, name: Task, input: object, expect: (v: unknown) => T): Promise<T> {
    const request = { system: this.#system(name, job.brief), purpose: `workshop-${name}`, expect };
    const spend = (usage: { inputTokens: number; outputTokens: number }): void => {
      job.tokens.calls += 1;
      job.tokens.inputTokens += usage.inputTokens;
      job.tokens.outputTokens += usage.outputTokens;
    };
    for (let attempt = 0, rejected = ""; ; attempt++) {
      try {
        const reply = await provider.complete({
          ...request,
          input: JSON.stringify(rejected ? { ...input, previousReplyRejected: rejected } : input),
        });
        spend(reply.usage);
        return reply.value;
      } catch (error) {
        if (error instanceof LlmError) spend(error.usage);
        if (attempt || !(error instanceof LlmError && error.kind === "bad_reply")) throw error;
        rejected = error.message;
      }
    }
  }

  #note(job: Job, text: string): void {
    job.log.push(text);
    this.#options.save(job);
  }

  #lessons(job: Job): string {
    const file = join(this.folder(job), "PRZYKLADY-ZASAD.md");
    return existsSync(file) ? readFileSync(file, "utf8").slice(-4000) : "";
  }

  #write(job: Job, name: string, text: string): void {
    mkdirSync(this.folder(job), { recursive: true });
    writeFileSync(join(this.folder(job), name), text);
  }

  /** Writes the card, or rewrites it with the user's correction. */
  async writeCard(job: Job, provider: Provider, correction?: string): Promise<void> {
    this.#note(job, correction ? "Poprawiam kartę…" : "Piszę kartę zasad…");
    const lessons = this.#lessons(job);
    job.card = await this.#ask(
      job,
      provider,
      "card",
      {
        ...(job.brief ? { order: describeBrief(job.brief) } : {}),
        description: job.description,
        ...(correction ? { card: job.card, correction } : {}),
        ...(lessons ? { lessons } : {}),
      },
      expectCard,
    );
    if (correction) {
      mkdirSync(this.folder(job), { recursive: true });
      appendFileSync(
        join(this.folder(job), "PRZYKLADY-ZASAD.md"),
        `\n## Poprawka właściciela (${new Date().toISOString().slice(0, 10)})\n\n${correction.trim()}\n`,
      );
    }
    job.phase = "card";
    job.result = null;
    this.#note(job, "Karta gotowa. Przeczytaj ją i popraw albo kliknij „Dalej”.");
  }

  /** Draws the game, or draws it again with what the user did not like. */
  async drawGame(job: Job, provider: Provider, correction?: string): Promise<void> {
    const folder = this.folder(job);
    const engine = existsSync(join(folder, "gra.mjs")) ? readFileSync(join(folder, "gra.mjs"), "utf8") : fail("no engine");
    const before = existsSync(join(folder, "widok.js")) ? readFileSync(join(folder, "widok.js"), "utf8") : null;
    const art: Record<string, string> = readArt(folder);
    this.#note(job, correction ? "Poprawiam grafikę…" : "Rysuję planszę i obrazki. To trwa kilka minut…");
    const { samples } = await this.#options.paint({ engine });
    const input = {
      card: job.card,
      engine,
      samples,
      ...(before ? { widok: before, art: Object.keys(art) } : {}),
      ...(correction ? { correction } : {}),
    };
    let picture = await this.#ask(job, provider, "widok", input, expectPicture);
    let problems: string[] = [];
    for (let attempt = 0; ; attempt++) {
      Object.assign(art, picture.grafika);
      ({ problems } = await this.#options.paint({ engine, widok: picture.widok, art: Object.keys(art) }));
      if (!problems.length || attempt >= MAX_DRAWING_REPAIRS) break;
      this.#note(job, `Próbne rysowanie: ${problems[0]!.slice(0, 160)}. Poprawka ${attempt + 1}.`);
      picture = await this.#ask(job, provider, "widok", { ...input, widok: picture.widok, art: Object.keys(art), problems }, expectPicture);
    }
    this.#write(job, "widok.js", picture.widok);
    mkdirSync(join(folder, "grafika"), { recursive: true });
    for (const [name, svg] of Object.entries(picture.grafika)) writeFileSync(join(folder, "grafika", `${name}.svg`), svg);
    this.#note(job, problems.length ? `Grafika zapisana, ale z błędem: ${problems[0]}` : "Grafika gotowa. Otwórz stół.");
  }

  /** Examples, engine, check and at most MAX_REPAIRS repairs. */
  async build(job: Job, provider: Provider): Promise<void> {
    const card = job.card ?? fail("no card");
    job.phase = "building";
    job.result = null;
    this.#note(job, "Piszę przykłady z karty…");
    const examples = await this.#ask(job, provider, "examples", { card }, expectExamples);
    this.#note(job, `Przykładów: ${examples.length}. Piszę silnik…`);
    let source = await this.#ask(job, provider, "engine", { card, examples }, expectSource);

    const check = async (input: CheckInput): Promise<CheckReport> => {
      try {
        return await this.#options.check(input);
      } catch (error) {
        // An engine that cannot even be loaded is one more mistake to repair.
        return {
          umowa: [{ co: "silnik się nie uruchamia", ile: 1, tresc: (error as Error).message }],
          niezgodnosci: [],
          przyklady: input.examples.map((e) => ({ id: (e as Example).id, zasada: (e as Example).zasada, waga: "blokuje", wynik: 0, bledy: [], W: [] })),
          martwe: [],
        };
      }
    };

    this.#note(job, "Sprawdzam silnik…");
    let report = await check({ engine: source, card, examples });
    let best = { source, examples: [...examples], report };
    let repairs = 0;
    const changed: string[] = [];
    while (!passedAll(report) && repairs < MAX_REPAIRS) {
      const state = outcome(report, repairs, changed);
      const problem = state.problems[0]!;
      const contract = report.umowa.length + report.niezgodnosci.length > 0;
      const example = contract ? undefined : examples.find((e) => e.id === failing(report)[0]?.id);
      repairs += 1;
      this.#note(job, `Zgodnych przykładów ${state.full} z ${examples.length}. Poprawka ${repairs}: ${problem.slice(0, 160)}`);
      const fix = await this.#ask(job, provider, "fix", { card, source, problem, ...(example ? { example } : {}) }, expectFix);
      if ("source" in fix) source = fix.source;
      else {
        const i = examples.findIndex((e) => e.id === fix.example.id);
        if (i < 0) continue;
        examples[i] = fix.example;
        changed.push(`${fix.example.id}: ${fix.why}`);
      }
      report = await check({ engine: source, card, examples });
      if (score(report) >= score(best.report)) best = { source, examples: [...examples], report };
    }

    job.result = outcome(best.report, repairs, changed);
    this.#write(job, "karta.md", card);
    this.#write(job, "gra.mjs", best.source);
    this.#write(job, "przyklady.json", JSON.stringify(best.examples, null, 1));
    this.#write(
      job,
      "wynik.json",
      JSON.stringify({ passed: job.result.passed, problems: job.result.problems, hiddenRoles: hasHiddenRoles(job) }),
    );
    job.phase = "built";
    this.#note(job, job.result.passed ? "Silnik przeszedł sprawdzenie." : "Silnik nie przeszedł do końca. Zobacz, co jest źle.");
  }
}

const hasHiddenRoles = (job: Job): boolean =>
  job.brief?.relation === "ukryty_zdrajca" || job.brief?.relation === "zmiana_stron" || (job.brief?.features.ukryta_informacja_blef ?? 0) >= 0.5;
