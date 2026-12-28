// The workshop over HTTP, behind the same password as the design API. Model steps and
// checks run in the background: a request answers 202 and the page polls the job.
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import { ART_NAME, CardGames, MAX_SVG, readArt } from "../card-games.js";
import { MAX_DESCRIPTION, type DesignApi, type Reply } from "../design-api.js";
import { loadAtlas, parseBrief, similarGames, type Brief } from "../elicit/brief.js";
import { LlmError, type Provider } from "../llm/provider.js";
import { JsonStore } from "../store.js";
import { TableError } from "../tables.js";
import { skillChecker, type Checker } from "./check.js";
import { skillPainter, type Painter } from "./graphics.js";
import { Workshop, type Job } from "./workshop.js";

export const MAX_JOBS = 40;
export const MAX_CORRECTION = 2000;
/** Room for one SVG drawn elsewhere, e.g. exported from Penpot. */
export const MAX_ART_BODY_BYTES = MAX_SVG + 64 * 1024;
/** Writing a whole engine takes minutes. */
export const WORKSHOP_TIMEOUT_MS = 15 * 60_000;

export class WorkshopApi {
  readonly #designs: DesignApi;
  readonly #store: JsonStore<Job>;
  readonly #workshop: Workshop;
  readonly #games: CardGames;
  readonly #busy = new Set<string>();

  constructor(
    designs: DesignApi,
    check: Checker = skillChecker(join(designs.dataDir, "skill")),
    paint: Painter = skillPainter(join(designs.dataDir, "skill")),
  ) {
    this.#designs = designs;
    this.#store = new JsonStore<Job>(join(designs.dataDir, "warsztat"), "workshop job");
    this.#games = new CardGames(designs.dataDir);
    this.#workshop = new Workshop({ dataDir: designs.dataDir, check, paint, save: (job) => this.#save(job) });
  }

  #save(job: Job): void {
    job.updatedAt = new Date().toISOString();
    this.#store.save(job);
  }

  #view(job: Job): Job & { busy: boolean } {
    return { ...job, busy: this.#busy.has(job.id) };
  }

  #job(id: string): Job {
    const job = this.#store.get(id);
    if (!job) throw new TableError(404, "Nie ma takiej gry w warsztacie.");
    return job;
  }

  #start(job: Job, step: (provider: Provider) => Promise<void>, model?: string): Reply {
    const name = process.env.WORKSHOP_PROVIDER || "claude";
    const effort = model ? process.env.WORKSHOP_EFFORT || "high" : undefined;
    const provider = this.#designs.provider(name, undefined, WORKSHOP_TIMEOUT_MS, model, effort);
    job.error = null;
    this.#busy.add(job.id);
    this.#save(job);
    void (async () => {
      try {
        await step(provider);
      } catch (error) {
        console.error(error);
        job.error =
          error instanceof LlmError
            ? error.kind === "timeout" ? "Model nie odpowiedział na czas. Spróbuj ponownie." : "Wywołanie modelu się nie udało. Spróbuj ponownie."
            : "Błąd serwera.";
        if (job.phase === "building") job.phase = "card";
      } finally {
        try {
          this.#save(job);
        } catch (error) {
          console.error(error);
        }
        this.#busy.delete(job.id);
      }
    })();
    return { status: 202, body: this.#view(job) };
  }

  /** Writing code and drawings gets the stronger model; WORKSHOP_MODEL overrides it. */
  #strong(): string {
    return process.env.WORKSHOP_MODEL || "opus";
  }

  #view_(job: Job): Job & { busy: boolean; art: string[]; drawn: boolean } {
    const folder = this.#workshop.folder(job);
    return { ...this.#view(job), art: Object.keys(readArt(folder)), drawn: existsSync(join(folder, "widok.js")) };
  }

  #create(body: Record<string, unknown>): Reply {
    if (this.#store.ids().length >= MAX_JOBS) throw new TableError(409, "Osiągnięto limit gier w warsztacie. Usuń którąś.");
    const at = new Date().toISOString();
    const id = randomUUID();
    const job: Job = {
      id, createdAt: at, updatedAt: at, brief: null, description: "", game: `w-${id.slice(0, 8)}`, card: null,
      phase: "new", log: [], result: null, error: null, tokens: { calls: 0, inputTokens: 0, outputTokens: 0 },
    };
    // A game that already has a card: its rules can be changed in words like any other.
    if (body.from !== undefined) {
      const from = String(body.from);
      const known = this.#games.list().some((g) => g.id === from);
      if (!known) throw new TableError(404, "Nie ma takiej gry.");
      job.card = readFileSync(join(this.#designs.dataDir, "gry", from, "karta.md"), "utf8");
      job.description = `Na podstawie gry ${from}.`;
      job.phase = "card";
      this.#save(job);
      return { status: 201, body: this.#view(job) };
    }
    let brief: Brief | null;
    try {
      brief = parseBrief(body.brief);
    } catch {
      throw new TableError(400, "Błędne ustawienia suwaków.");
    }
    const description = body.description ?? "";
    if (typeof description !== "string" || description.length > MAX_DESCRIPTION || (!brief && !description.trim())) {
      throw new TableError(400, "Ustaw suwaki albo napisz opis.");
    }
    if (brief) brief.similar = similarGames(brief, loadAtlas(join(this.#designs.dataDir, "atlas.json")));
    job.brief = brief;
    job.description = description;
    if (!existsSync(join(this.#designs.dataDir, "skill", "SKILL.md"))) throw new TableError(503, "Brak skilla na serwerze.");
    return this.#start(job, (provider) => this.#workshop.writeCard(job, provider));
  }

  /** Handles a path under /api/warsztat; null when there is no such route. */
  async handle(path: string, req: IncomingMessage, readBody: () => Promise<Record<string, unknown>>): Promise<Reply | null> {
    this.#designs.authorize(req);
    const [id, action, part, ...rest] = path.split("/").slice(3);
    if (rest.length || (part !== undefined && action !== "grafika")) return null;
    const method = req.method;
    if (id === undefined) {
      if (method === "POST") return this.#create(await readBody());
      if (method !== "GET") return null;
      const jobs = this.#store.list().map((j) => ({
        id: j.id,
        title: /^# (.+)/.exec(j.card ?? "")?.[1] ?? null,
        phase: j.phase,
        passed: j.result?.passed ?? null,
        busy: this.#busy.has(j.id),
        updatedAt: j.updatedAt,
      }));
      return { status: 200, body: { jobs } };
    }
    if (action === undefined) {
      if (method === "GET") return { status: 200, body: this.#view_(this.#job(id)) };
      if (method !== "DELETE") return null;
      if (this.#busy.has(id)) throw new TableError(409, "Model jeszcze pracuje.");
      this.#store.delete(id);
      return { status: 200, body: {} };
    }
    if (action === "grafika" && part !== undefined) {
      // One picture: read it, or put back a version drawn elsewhere.
      if (!ART_NAME.test(part)) return null;
      const job = this.#job(id);
      const file = join(this.#workshop.folder(job), "grafika", `${part}.svg`);
      if (!existsSync(file)) throw new TableError(404, "Nie ma takiego obrazka.");
      if (method === "GET") return { status: 200, body: { svg: readFileSync(file, "utf8") } };
      if (method !== "POST") return null;
      const { svg } = await readBody();
      if (typeof svg !== "string" || !/<svg[\s>]/.test(svg.slice(0, 2000)) || svg.length > MAX_SVG) {
        throw new TableError(400, "To nie jest plik SVG albo jest za duży.");
      }
      writeFileSync(file, svg);
      return { status: 200, body: {} };
    }
    if (method !== "POST" || (action !== "popraw" && action !== "dalej" && action !== "grafika")) return null;
    const body = await readBody();
    // Loaded after the body has arrived: from here to the start of a step nothing awaits.
    const job = this.#job(id);
    if (this.#busy.has(id)) throw new TableError(409, "Model jeszcze pracuje.");
    if (action === "dalej") {
      if (!job.card) throw new TableError(409, "Najpierw musi powstać karta.");
      return this.#start(job, (provider) => this.#workshop.build(job, provider));
    }
    if (action === "grafika") {
      if (job.phase !== "built") throw new TableError(409, "Najpierw zbuduj grę.");
      const wish = body.text;
      if (wish !== undefined && (typeof wish !== "string" || wish.length > MAX_CORRECTION)) {
        throw new TableError(400, `Napisz do ${MAX_CORRECTION} znaków.`);
      }
      return this.#start(job, (provider) => this.#workshop.drawGame(job, provider, wish?.trim() || undefined), this.#strong());
    }
    const text = body.text;
    if (typeof text !== "string" || !text.trim() || text.length > MAX_CORRECTION) {
      throw new TableError(400, `Napisz poprawkę (do ${MAX_CORRECTION} znaków).`);
    }
    if (!job.card) return this.#start(job, (provider) => this.#workshop.writeCard(job, provider));
    return this.#start(job, (provider) => this.#workshop.writeCard(job, provider, text));
  }
}
