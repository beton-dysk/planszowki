// Saved designs and generated games: one JSON file each in <data dir>/designs and
// <data dir>/games. All calls are synchronous: the files are small and few, and no two
// requests can interleave inside one call.
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Meta } from "./core/types.js";
import type { Step } from "./elicit/interview.js";
import type { ScenarioSource } from "./gates/scenarios.js";
import { validMeta } from "./gates/run.js";
import type { Failure, Progress } from "./generate/generate.js";
import type { BotReport } from "./gates/bot.js";
import { checkPresentation, type Presentation } from "./present/schema.js";
import type { Usage } from "./llm/log.js";

export interface Design {
  id: string;
  createdAt: string;
  updatedAt: string;
  provider: string;
  description: string | null;
  /** What the user has to do next, with the card; null until the first draft. */
  step: Step | null;
  /** Totals of all model calls made for this design, failed ones included. */
  tokens: Usage & { calls: number };
  /** Why the last model step failed, in Polish. */
  error: string | null;
}

// Ids come from request paths: nothing but a UUID may reach the file system.
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** One run of the generator: the rules it wrote, their tests and what the gates said. */
export interface GeneratedGame {
  id: string;
  designId: string;
  title: string;
  provider: string;
  createdAt: string;
  updatedAt: string;
  status: "generating" | "passed" | "failed";
  /** Listed in the public lobby; only a passed game can be. */
  published: boolean;
  /** The latest steps of the generator, oldest first. */
  progress: Progress[];
  tokens: Usage & { calls: number };
  /** Why the generation failed, in Polish. */
  reason: string | null;
  source: string | null;
  tests: ScenarioSource[] | null;
  meta: Meta | null;
  report: {
    attempts: number;
    repairs: number;
    rewrites: number;
    bot: BotReport | null;
    failure: Failure | null;
  } | null;
  /** How the table looks; null or missing means the generic view. */
  presentation?: Presentation | null;
  /** Why the last attempt at a presentation failed, in Polish. */
  presentationError?: string | null;
}

export class JsonStore<T extends { id: string; createdAt: string }> {
  readonly #dir: string;
  readonly #what: string;

  constructor(dir: string, what: string) {
    this.#dir = dir;
    this.#what = what;
  }
  #file(id: string): string {
    return join(this.#dir, `${id}.json`);
  }

  get(id: string): T | undefined {
    if (!ID.test(id)) return undefined;
    try {
      return JSON.parse(readFileSync(this.#file(id), "utf8")) as T;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }

  ids(): string[] {
    try {
      return readdirSync(this.#dir)
        .filter((name) => name.endsWith(".json"))
        .map((name) => name.slice(0, -".json".length))
        .filter((id) => ID.test(id));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }

  /** Newest first. A damaged file is logged and left out, so the others stay usable. */
  list(): T[] {
    const items: T[] = [];
    for (const id of this.ids()) {
      try {
        const item = this.get(id);
        if (item) items.push(item);
      } catch (error) {
        console.error(`cannot read ${this.#what} ${id}: ${(error as Error).message}`);
      }
    }
    return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /** Written aside and renamed, so a crash never leaves half a file. */
  save(item: T): void {
    mkdirSync(this.#dir, { recursive: true });
    const file = this.#file(item.id);
    writeFileSync(`${file}.tmp`, JSON.stringify(item));
    renameSync(`${file}.tmp`, file);
  }

  delete(id: string): void {
    if (ID.test(id)) rmSync(this.#file(id), { force: true });
  }
}

export class DesignStore extends JsonStore<Design> {
  constructor(dataDir: string) {
    super(join(dataDir, "designs"), "design");
  }
}

/** A generated game has its own id space in the lobby, so it never hides a built-in one. */
export const PUBLIC_PREFIX = "g-";

export class GameStore extends JsonStore<GeneratedGame> {
  constructor(dataDir: string) {
    super(join(dataDir, "games"), "game");
  }

  /** What the lobby shows. A damaged record is logged and left out. */
  published(): Meta[] {
    return this.list().flatMap((game) => {
      if (game.status !== "passed" || !game.published) return [];
      if (!validMeta(game.meta!) || typeof game.source !== "string") {
        console.error(`game ${game.id} is damaged`);
        return [];
      }
      return [{ ...game.meta!, id: PUBLIC_PREFIX + game.id }];
    });
  }

  /** The valid presentation of a game listed by `published`, or null. */
  presentation(publicId: string): Presentation | null {
    if (!publicId.startsWith(PUBLIC_PREFIX)) return null;
    try {
      const game = this.get(publicId.slice(PUBLIC_PREFIX.length));
      if (game?.status !== "passed" || !game.published || !game.presentation) return null;
      return checkPresentation(game.presentation).length ? null : game.presentation;
    } catch (error) {
      console.error(`cannot read the presentation of ${publicId}: ${(error as Error).message}`);
      return null;
    }
  }

  /** The rules of a game listed by `published`. */
  source(publicId: string): string {
    const source = this.get(publicId.slice(PUBLIC_PREFIX.length))?.source;
    if (typeof source !== "string") throw new Error(`no source for the game ${publicId}`);
    return source;
  }
}
