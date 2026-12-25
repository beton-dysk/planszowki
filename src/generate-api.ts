// The generation API: turns a finished design into a game, over HTTP. Like the design
// API it can spend model tokens, so every route needs the same password.
//
// A generation takes minutes: it answers 202 and runs in the background, and the
// client reads the game until `status` is no longer "generating".
import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { DesignApi, Reply } from "./design-api.js";
import type { GameCard } from "./elicit/card.js";
import { workerRunners } from "./gates/in-worker.js";
import { generateGame, type GenerateOptions } from "./generate/generate.js";
import { consoleLog, type CallLog } from "./llm/log.js";
import type { Provider } from "./llm/provider.js";
import { GameStore, type GeneratedGame } from "./store.js";
import { TableError } from "./tables.js";

/** Each played game keeps a sandbox of at least 16 MiB, so their number is limited. */
export const MAX_GAMES = 20;
const MAX_PROGRESS = 100;
/** Writing a whole game takes much longer than an interview step. */
const MODEL_TIMEOUT_MS = 10 * 60_000;

export type Settings = Pick<GenerateOptions, "gates" | "scenarios" | "bot" | "maxRepairs">;

export class GenerateApi {
  readonly games: GameStore;
  readonly #designs: DesignApi;
  readonly #settings: Settings;
  /** The game being generated; one at a time. In memory: a restart ends it. */
  #running: string | null = null;

  constructor(designs: DesignApi, settings: Settings = {}) {
    this.#designs = designs;
    this.#settings = settings;
    this.games = new GameStore(designs.dataDir);
  }

  #load(id: string): GeneratedGame {
    const game = this.games.get(id);
    if (!game) throw new TableError(404, "Nie ma takiej gry.");
    return this.#current(game);
  }

  /** A generation cut off by a restart is a failed one. */
  #current(game: GeneratedGame): GeneratedGame {
    if (game.status !== "generating" || game.id === this.#running) return game;
    return { ...game, status: "failed", reason: "Generowanie przerwał restart serwera." };
  }

  #save(game: GeneratedGame): void {
    game.updatedAt = new Date().toISOString();
    this.games.save(game);
  }

  async #run(game: GeneratedGame, provider: Provider, card: GameCard, calls: () => number): Promise<void> {
    try {
      const result = await generateGame(provider, card, {
        ...this.#settings,
        runners: workerRunners,
        onProgress: (progress) => {
          game.progress.push(progress);
          if (game.progress.length > MAX_PROGRESS) game.progress.shift();
          game.tokens = { ...progress.usage, calls: calls() };
          this.#save(game);
        },
      });
      const { attempts, repairs, rewrites, usage } = result;
      game.tokens = { ...usage, calls: result.calls };
      game.source = result.source;
      game.report = {
        attempts,
        repairs,
        rewrites,
        bot: result.ok ? result.bot : null,
        failure: result.ok ? null : result.failure,
      };
      if (result.ok) {
        game.status = "passed";
        game.tests = result.tests;
        game.meta = result.meta;
        game.title = result.meta.title;
      } else {
        game.status = "failed";
        game.reason = result.reason;
      }
    } catch (error) {
      console.error(error);
      game.status = "failed";
      game.reason = "Błąd serwera.";
    }
    try {
      this.#save(game);
    } catch (error) {
      console.error(error);
    } finally {
      this.#running = null;
    }
  }

  #start(body: Record<string, unknown>): Reply {
    if (this.#running) throw new TableError(409, "Trwa już generowanie innej gry.");
    if (typeof body.design !== "string") throw new TableError(400, "Błędne żądanie.");
    const { id: designId, step, provider: preferred } = this.#designs.design(body.design);
    if (step?.kind !== "done") throw new TableError(409, "Ten projekt nie jest jeszcze gotowy.");
    if (this.games.ids().length >= MAX_GAMES) {
      throw new TableError(409, "Osiągnięto limit gier. Usuń którąś z zapisanych.");
    }
    const name = body.provider ?? preferred;
    // Counted as the calls end: progress reports carry tokens only.
    let calls = 0;
    const count: CallLog = (record) => {
      consoleLog(record);
      calls++;
    };
    const provider = this.#designs.provider(name, count, MODEL_TIMEOUT_MS);
    const at = new Date().toISOString();
    const game: GeneratedGame = {
      id: randomUUID(),
      designId,
      title: step.card.fields.title.value ?? "",
      provider: name as string,
      createdAt: at,
      updatedAt: at,
      status: "generating",
      published: false,
      progress: [],
      tokens: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, calls: 0 },
      reason: null,
      source: null,
      tests: null,
      meta: null,
      report: null,
    };
    this.games.save(game);
    this.#running = game.id;
    const reply: Reply = { status: 202, body: structuredClone(game) };
    void this.#run(game, provider, step.card, () => calls);
    return reply;
  }

  /** Handles a path under /api/generated; null when there is no such route. */
  async handle(path: string, req: IncomingMessage, readBody: () => Promise<Record<string, unknown>>): Promise<Reply | null> {
    this.#designs.authorize(req);
    const [id, action, ...rest] = path.split("/").slice(3);
    if (rest.length) return null;
    const method = req.method;
    if (id === undefined) {
      // Nothing awaits after the body has arrived, so two requests cannot both start.
      if (method === "POST") return this.#start(await readBody());
      if (method !== "GET") return null;
      const games = this.games.list().map((game) => {
        const { designId, title, provider, createdAt, status, published, reason, tokens } = this.#current(game);
        return { id: game.id, designId, title, provider, createdAt, status, published, reason, tokens };
      });
      return { status: 200, body: { games } };
    }
    if (action === undefined) {
      if (method === "GET") return { status: 200, body: this.#load(id) };
      if (method !== "DELETE") return null;
      if (this.#load(id).status === "generating") throw new TableError(409, "Ta gra jest właśnie generowana.");
      this.games.delete(id);
      return { status: 200, body: {} };
    }
    if (action !== "publish" || method !== "POST") return null;
    const game = this.#load(id);
    if (game.status !== "passed") throw new TableError(409, "Opublikować można tylko grę, która przeszła testy.");
    game.published = true;
    this.#save(game);
    return { status: 200, body: game };
  }
}
