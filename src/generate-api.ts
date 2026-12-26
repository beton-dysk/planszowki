// The generation API: turns a finished design into a game, over HTTP. Like the design
// API it can spend model tokens, so every route needs the same password.
//
// A generation takes minutes: it answers 202 and runs in the background, and the
// client reads the game until `status` is no longer "generating".
//
// A passed game also gets a presentation; POST .../presentation asks for a new one,
// and the client reads the game until `presenting` is false.
import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { DesignApi, Reply } from "./design-api.js";
import { describeBrief } from "./elicit/brief.js";
import type { GameCard } from "./elicit/card.js";
import { workerRunners } from "./gates/in-worker.js";
import { generateGame, type GenerateOptions } from "./generate/generate.js";
import { presentGame } from "./generate/present.js";
import { consoleLog, type CallLog } from "./llm/log.js";
import type { Provider } from "./llm/provider.js";
import { GameStore, PUBLIC_PREFIX, type GeneratedGame } from "./store.js";
import { TableError } from "./tables.js";

/** Each played game keeps a sandbox of at least 16 MiB, so their number is limited. */
export const MAX_GAMES = 20;
const MAX_PROGRESS = 100;
/** Writing a whole game takes much longer than an interview step. */
const MODEL_TIMEOUT_MS = 10 * 60_000;
const NO_PRESENTATION = "Nie udało się przygotować wyglądu gry.";

export type Settings = Pick<GenerateOptions, "gates" | "scenarios" | "bot" | "maxRepairs">;

export class GenerateApi {
  readonly games: GameStore;
  readonly #designs: DesignApi;
  readonly #settings: Settings;
  /** The game the model is working on; one at a time. In memory: a restart ends it. */
  #running: string | null = null;
  /** The running game has passed, but its first presentation is still on the way. */
  #finishing = false;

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

  /**
   * A generation cut off by a restart is a failed one. A passed game is shown as
   * generating until its first presentation is there, so it cannot be published yet.
   */
  #current(game: GeneratedGame): GeneratedGame {
    if (this.#finishing && game.id === this.#running) return { ...game, status: "generating" };
    if (game.status !== "generating" || game.id === this.#running) return game;
    return { ...game, status: "failed", reason: "Generowanie przerwał restart serwera." };
  }

  #save(game: GeneratedGame): void {
    game.updatedAt = new Date().toISOString();
    this.games.save(game);
  }

  /** A provider whose calls are counted as they end: progress reports carry tokens only. */
  #counted(name: unknown): { provider: Provider; calls: () => number } {
    let calls = 0;
    const count: CallLog = (record) => {
      consoleLog(record);
      calls++;
    };
    return { provider: this.#designs.provider(name, count, MODEL_TIMEOUT_MS), calls: () => calls };
  }

  /** Puts a new presentation into `game`; on failure it keeps what it had. */
  async #present(game: GeneratedGame, provider: Provider, card: GameCard | undefined): Promise<void> {
    const fields = card && {
      ...Object.fromEntries(Object.entries(card.fields).map(([name, f]) => [name, f.value])),
      ...(card.brief ? { brief: describeBrief(card.brief) } : {}),
    };
    const { presentation, usage } = await presentGame(provider, {
      gameId: PUBLIC_PREFIX + game.id,
      source: game.source!,
      meta: game.meta!,
      ...(fields ? { card: fields } : {}),
    });
    game.tokens.inputTokens += usage.inputTokens;
    game.tokens.cachedInputTokens += usage.cachedInputTokens;
    game.tokens.outputTokens += usage.outputTokens;
    if (presentation) game.presentation = presentation;
    game.presentationError = presentation ? null : NO_PRESENTATION;
  }

  async #represent(id: string, provider: Provider, card: GameCard | undefined, calls: () => number): Promise<void> {
    try {
      const game = this.#load(id);
      await this.#present(game, provider, card);
      // Read again: the game may have been published meanwhile.
      const latest = this.#load(id);
      const { presentation = null, presentationError = null } = game;
      this.#save({ ...latest, presentation, presentationError, tokens: { ...game.tokens, calls: game.tokens.calls + calls() } });
    } catch (error) {
      console.error(error);
    } finally {
      this.#running = null;
    }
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
        game.tests = result.tests;
        game.meta = result.meta;
        game.title = result.meta.title;
        game.status = "passed";
        // Saved first: a restart during the presentation must not lose a tested game.
        this.#finishing = true;
        this.#save(game);
        await this.#present(game, provider, card);
        game.tokens.calls = calls();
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
      this.#finishing = false;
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
    const { provider, calls } = this.#counted(name);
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
    void this.#run(game, provider, step.card, calls);
    return reply;
  }

  #restyle(id: string, body: Record<string, unknown>): Reply {
    if (this.#running) throw new TableError(409, "Trwa już generowanie innej gry.");
    const game = this.#load(id);
    if (game.status !== "passed") throw new TableError(409, "Wygląd można przygotować tylko dla gry, która przeszła testy.");
    const { provider, calls } = this.#counted(body.provider ?? game.provider);
    let card: GameCard | undefined;
    try {
      const { step } = this.#designs.design(game.designId);
      if (step?.kind === "done") card = step.card;
    } catch (error) {
      // The design may be deleted by now; the game says enough about itself.
      if (!(error instanceof TableError)) throw error;
    }
    this.#running = id;
    void this.#represent(id, provider, card, calls);
    return { status: 202, body: { ...game, presenting: true } };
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
      if (method === "GET") {
        const game = this.#load(id);
        return { status: 200, body: { ...game, presenting: game.status === "passed" && id === this.#running } };
      }
      if (method !== "DELETE") return null;
      if (this.#load(id).status === "generating" || id === this.#running) {
        throw new TableError(409, "Ta gra jest właśnie generowana.");
      }
      this.games.delete(id);
      return { status: 200, body: {} };
    }
    if (action === "presentation" && method === "POST") return this.#restyle(id, await readBody());
    if (action !== "publish" || method !== "POST") return null;
    const game = this.#load(id);
    if (game.status !== "passed") throw new TableError(409, "Opublikować można tylko grę, która przeszła testy.");
    game.published = true;
    this.#save(game);
    return { status: 200, body: game };
  }
}
