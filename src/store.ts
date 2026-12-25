// Saved designs: one JSON file each in <data dir>/designs. All calls are synchronous:
// the files are small and few, and no two requests can interleave inside one call.
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Step } from "./elicit/interview.js";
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

export class DesignStore {
  readonly #dir: string;

  constructor(dataDir: string) {
    this.#dir = join(dataDir, "designs");
  }

  #file(id: string): string {
    return join(this.#dir, `${id}.json`);
  }

  get(id: string): Design | undefined {
    if (!ID.test(id)) return undefined;
    try {
      return JSON.parse(readFileSync(this.#file(id), "utf8")) as Design;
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
  list(): Design[] {
    const designs: Design[] = [];
    for (const id of this.ids()) {
      try {
        const design = this.get(id);
        if (design) designs.push(design);
      } catch (error) {
        console.error(`cannot read design ${id}: ${(error as Error).message}`);
      }
    }
    return designs.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /** Written aside and renamed, so a crash never leaves half a file. */
  save(design: Design): void {
    mkdirSync(this.#dir, { recursive: true });
    const file = this.#file(design.id);
    writeFileSync(`${file}.tmp`, JSON.stringify(design));
    renameSync(`${file}.tmp`, file);
  }

  delete(id: string): void {
    if (ID.test(id)) rmSync(this.#file(id), { force: true });
  }
}
