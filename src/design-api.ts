// The design API: the interview over HTTP. Everything here can spend model tokens or
// shows the user's designs, so every route needs the password in GENERATE_PASSWORD.
//
// A model step can outlast a proxy's timeout, so it runs in the background: the request
// answers 202 and the client reads the design until `busy` is false.
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { FEATURES, LENGTHS, MAX_WORLD, RELATIONS, loadAtlas, parseBrief, similarGames, type Brief } from "./elicit/brief.js";
import { nextStep, reviewScenarios, startInterview } from "./elicit/interview.js";
import type { QuestionAnswer, Step, Verdict } from "./elicit/interview.js";
import { claudeProvider } from "./llm/claude.js";
import { consoleLog, NO_USAGE, type CallLog } from "./llm/log.js";
import { deepseekProvider, openaiProvider } from "./llm/openai.js";
import { LlmError, type LlmErrorKind, type Provider } from "./llm/provider.js";
import { DesignStore, type Design } from "./store.js";
import { TableError } from "./tables.js";

export const MAX_DESIGNS = 50;
export const MAX_DESCRIPTION = 8000;
/** One answer or scenario correction. */
export const MAX_ANSWER = 1000;
/** Fits the longest description even if every character is escaped. */
export const MAX_DESIGN_BODY_BYTES = 64 * 1024;

export const FAILURE_WINDOW_MS = 15 * 60_000;
export const MAX_FAILURES_PER_CLIENT = 5;
/** Client addresses come from proxy headers, so all clients together are capped too. */
export const MAX_FAILURES = 50;

// Resolved from dist/src/: local runs keep their data in dist/data.
const DEFAULT_DATA_DIR = fileURLToPath(new URL("../data", import.meta.url));

export type ProviderFactory = (log: CallLog, options?: { timeoutMs?: number; model?: string; effort?: string }) => Provider;

/** In order of preference: the first available one is the default. */
const PROVIDERS: Record<string, ProviderFactory> = {
  claude: (log, options) => claudeProvider({ ...options, log }),
  openai: (log, options) => openaiProvider({ ...options, log }),
  deepseek: (log, options) => deepseekProvider({ ...options, log }),
};

export interface DesignOptions {
  password?: string;
  dataDir?: string;
  providers?: Record<string, ProviderFactory>;
  now?: () => number;
}

export interface Reply {
  status: number;
  body: unknown;
}

const LLM_ERRORS: Record<LlmErrorKind, string> = {
  unavailable: "Wybrany dostawca modelu nie jest skonfigurowany.",
  timeout: "Model nie odpowiedział na czas. Spróbuj ponownie.",
  failed: "Wywołanie modelu nie powiodło się. Spróbuj ponownie.",
  bad_reply: "Model odpowiedział w złym formacie. Spróbuj ponownie.",
};

const digest = (value: Buffer): Buffer => createHash("sha256").update(value).digest();

/** Cloudflare's header for tunnel traffic, else the address Traefik saw. */
function clientOf(req: IncomingMessage): string {
  const cloudflare = req.headers["cf-connecting-ip"];
  if (typeof cloudflare === "string") return cloudflare;
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string") return forwarded.split(",").at(-1)!.trim();
  return req.socket.remoteAddress ?? "";
}

const isText = (value: unknown, max: number): value is string => typeof value === "string" && value.length <= max;

export class DesignApi {
  /** Where designs live; generated games go next to them. */
  readonly dataDir: string;
  readonly #password: string;
  readonly #store: DesignStore;
  readonly #providers: Record<string, ProviderFactory>;
  readonly #now: () => number;
  /** Designs with a model step under way. In memory: a restart ends every step. */
  readonly #busy = new Set<string>();
  /** Recent wrong passwords, oldest first. Never longer than MAX_FAILURES. */
  #failures: { client: string; at: number }[] = [];

  constructor(options: DesignOptions = {}) {
    this.#password = options.password ?? process.env.GENERATE_PASSWORD ?? "";
    this.dataDir = options.dataDir ?? (process.env.DATA_DIR || DEFAULT_DATA_DIR);
    this.#store = new DesignStore(this.dataDir);
    this.#providers = options.providers ?? PROVIDERS;
    this.#now = options.now ?? Date.now;
  }

  /** Throws unless the request carries the password. Shared with the generation API, lockout included. */
  authorize(req: IncomingMessage): void {
    if (!this.#password) throw new TableError(503, "Projektowanie gier jest wyłączone.");
    const given = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
    if (given === undefined) throw new TableError(401, "Podaj hasło.");
    const client = clientOf(req);
    const since = this.#now() - FAILURE_WINDOW_MS;
    this.#failures = this.#failures.filter((failure) => failure.at > since);
    const own = this.#failures.filter((failure) => failure.client === client).length;
    // Checked before the password, so a locked out client learns nothing by guessing.
    if (own >= MAX_FAILURES_PER_CLIENT || this.#failures.length >= MAX_FAILURES) {
      throw new TableError(429, "Za dużo błędnych prób. Spróbuj później.");
    }
    // Node reads header bytes as latin1; hashes make both sides the same length.
    const matches = timingSafeEqual(digest(Buffer.from(given, "latin1")), digest(Buffer.from(this.#password, "utf8")));
    if (!matches) {
      this.#failures.push({ client, at: this.#now() });
      throw new TableError(401, "Błędne hasło.");
    }
  }

  provider(name: unknown, log: CallLog = consoleLog, timeoutMs?: number, model?: string, effort?: string): Provider {
    if (typeof name !== "string" || !Object.hasOwn(this.#providers, name)) {
      throw new TableError(400, "Nieznany dostawca modelu.");
    }
    const provider = this.#providers[name]!(log, { ...(timeoutMs === undefined ? {} : { timeoutMs }), ...(model ? { model } : {}), ...(effort ? { effort } : {}) });
    if (!provider.available) throw new TableError(400, LLM_ERRORS.unavailable);
    return provider;
  }

  #providerList(): { name: string; model: string; available: boolean }[] {
    return Object.entries(this.#providers).map(([name, create]) => {
      const { model, available } = create(consoleLog);
      return { name, model, available };
    });
  }

  design(id: string): Design {
    const design = this.#store.get(id);
    if (!design) throw new TableError(404, "Nie ma takiego projektu.");
    return design;
  }

  #idle(id: string): Design {
    const design = this.design(id);
    if (this.#busy.has(id)) throw new TableError(409, "Model jeszcze pracuje nad tym projektem.");
    return design;
  }

  #view(design: Design): Design & { busy: boolean } {
    return { ...design, busy: this.#busy.has(design.id) };
  }

  #save(design: Design): void {
    design.updatedAt = new Date(this.#now()).toISOString();
    this.#store.save(design);
  }

  /** Starts a model step; its result, error and token use end up in the design file. */
  #start(design: Design, step: (provider: Provider) => Promise<Step>): Reply {
    const provider = this.provider(design.provider, (record) => {
      consoleLog(record);
      design.tokens.calls += 1;
      design.tokens.inputTokens += record.inputTokens;
      design.tokens.cachedInputTokens += record.cachedInputTokens;
      design.tokens.outputTokens += record.outputTokens;
    });
    design.error = null;
    this.#save(design);
    this.#busy.add(design.id);
    const run = async (): Promise<void> => {
      try {
        design.step = await step(provider);
      } catch (error) {
        console.error(error);
        design.error = error instanceof LlmError ? LLM_ERRORS[error.kind] : "Błąd serwera.";
      }
      try {
        this.#save(design);
      } catch (error) {
        console.error(error);
      } finally {
        this.#busy.delete(design.id);
      }
    };
    void run();
    return { status: 202, body: this.#view(design) };
  }

  #create(body: Record<string, unknown>): Reply {
    if (this.#store.ids().length >= MAX_DESIGNS) {
      throw new TableError(409, "Osiągnięto limit projektów. Usuń któryś z zapisanych.");
    }
    const fallback = this.#providerList().find((p) => p.available)?.name;
    if (body.provider === undefined && !fallback) throw new TableError(503, "Żaden dostawca modelu nie jest skonfigurowany.");
    const provider = body.provider ?? fallback;
    this.provider(provider);
    const at = new Date(this.#now()).toISOString();
    const design: Design = {
      id: randomUUID(),
      createdAt: at,
      updatedAt: at,
      provider: provider as string,
      description: null,
      step: null,
      tokens: { ...NO_USAGE, calls: 0 },
      error: null,
    };
    this.#store.save(design);
    return { status: 201, body: this.#view(design) };
  }

  #describe(design: Design, { description, brief: ordered }: Record<string, unknown>): Reply {
    if (design.step) throw new TableError(409, "Ten projekt ma już opis.");
    let brief: Brief | null;
    try {
      brief = parseBrief(ordered);
    } catch {
      throw new TableError(400, "Błędne ustawienia suwaków.");
    }
    // With the sliders set, the words are optional.
    if (!isText(description, MAX_DESCRIPTION) || (!brief && !description.trim())) {
      throw new TableError(400, `Opis musi mieć od 1 do ${MAX_DESCRIPTION} znaków.`);
    }
    if (brief) brief.similar = similarGames(brief, this.#atlas());
    design.description = description;
    return this.#start(design, (provider) => startInterview(provider, description, brief));
  }

  /** Known games, from a file next to the designs that is not part of the repository. */
  #atlas() {
    return loadAtlas(join(this.dataDir, "atlas.json"));
  }

  /** `answers` follows the order of the pending questions; a blank one accepts the default. */
  #answer(design: Design, { answers }: Record<string, unknown>): Reply {
    const step = design.step;
    if (step?.kind !== "questions") throw new TableError(409, "Ten projekt nie czeka na odpowiedzi.");
    if (!Array.isArray(answers) || answers.length !== step.questions.length || !answers.every((a) => isText(a, MAX_ANSWER))) {
      throw new TableError(400, `Potrzeba ${step.questions.length} odpowiedzi, każda do ${MAX_ANSWER} znaków.`);
    }
    const paired: QuestionAnswer[] = step.questions.map((question, i) => ({ question, answer: answers[i] as string }));
    return this.#start(design, (provider) => nextStep(provider, step.card, paired));
  }

  #review(design: Design, { verdicts }: Record<string, unknown>): Reply {
    const step = design.step;
    if (step?.kind !== "scenarios") throw new TableError(409, "Ten projekt nie czeka na ocenę scenariuszy.");
    const open = new Set(step.scenarios.map((s) => s.id));
    const invalid = new TableError(400, "Błędna ocena scenariuszy.");
    if (!Array.isArray(verdicts) || !verdicts.length) throw invalid;
    const checked: Verdict[] = verdicts.map((verdict: unknown) => {
      const { id, correction } = (verdict ?? {}) as Record<string, unknown>;
      // Deleting from the set also rejects a second verdict on the same scenario.
      if (typeof id !== "string" || !open.delete(id)) throw invalid;
      if (correction === undefined) return { id };
      if (!isText(correction, MAX_ANSWER)) throw invalid;
      return { id, correction };
    });
    return this.#start(design, (provider) => reviewScenarios(provider, step.card, checked));
  }

  /** Handles a path under /api/designs; null when there is no such route. */
  async handle(path: string, req: IncomingMessage, readBody: () => Promise<Record<string, unknown>>): Promise<Reply | null> {
    this.authorize(req);
    const [id, action, ...rest] = path.split("/").slice(3);
    if (rest.length) return null;
    const method = req.method;
    if (id === undefined) {
      if (method === "POST") return this.#create(await readBody());
      if (method !== "GET") return null;
      const designs = this.#store.list().map((d) => ({
        id: d.id,
        title: d.step?.card.fields.title.value ?? null,
        kind: d.step?.kind ?? null,
        provider: d.provider,
        updatedAt: d.updatedAt,
        tokens: d.tokens,
        busy: this.#busy.has(d.id),
      }));
      return { status: 200, body: { designs } };
    }
    if (id === "providers" && action === undefined) {
      return method === "GET" ? { status: 200, body: { providers: this.#providerList() } } : null;
    }
    if (id === "features" && action === undefined) {
      const body = { features: FEATURES, relations: RELATIONS, lengths: LENGTHS, maxWorld: MAX_WORLD };
      return method === "GET" ? { status: 200, body } : null;
    }
    if (action === undefined) {
      if (method === "GET") return { status: 200, body: this.#view(this.design(id)) };
      if (method !== "DELETE") return null;
      this.#idle(id);
      this.#store.delete(id);
      return { status: 200, body: {} };
    }
    if (method !== "POST" || !["provider", "description", "answers", "scenarios"].includes(action)) return null;
    const body = await readBody();
    // Loaded after the body has arrived: from here to the start of a step nothing awaits.
    const design = this.#idle(id);
    if (action === "description") return this.#describe(design, body);
    if (action === "answers") return this.#answer(design, body);
    if (action === "scenarios") return this.#review(design, body);
    this.provider(body.provider);
    design.provider = body.provider as string;
    this.#save(design);
    return { status: 200, body: this.#view(design) };
  }
}
