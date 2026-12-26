// Game tables in memory. All rules run in the sandbox; a seat only ever gets its own view and options.
import { randomBytes, randomInt } from "node:crypto";
import { readdir } from "node:fs/promises";
import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import { eventsFor, type Pending } from "./core/core.js";
import type { GameEvent, LoggedEvent, Meta, Seat, State } from "./core/types.js";
import { bundleSource } from "./gates/bundle.js";
import { bundleGame } from "./sandbox/bundle.js";
import { Sandbox } from "./sandbox/sandbox.js";
import type { GameStore } from "./store.js";

/** Bot moves made for one request before giving up; far above the longest real game. */
const MAX_BOT_MOVES = 10_000;
/** Moves whose events a table remembers. */
const MAX_LOGGED_MOVES = 1000;

export interface TableLimits {
  maxTables: number;
  /** A table nobody has asked about for this long is removed. */
  idleMs: number;
  now: () => number;
  /** Pause before each bot move, so that people can follow it; 0 lets bots move at once. */
  botDelayMs: number;
}

/** The published generated games. */
export type Library = Pick<GameStore, "published" | "source">;

const NO_LIBRARY: Library = { published: () => [], source: () => "" };

const DEFAULT_LIMITS: TableLimits = { maxTables: 100, idleMs: 2 * 60 * 60 * 1000, now: Date.now, botDelayMs: 0 };

/** `message` is shown to players. */
export class TableError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "TableError";
  }
}

interface Game {
  meta: Meta;
  sandbox: Sandbox;
}

interface Table {
  meta: Meta;
  sandbox: Sandbox;
  state: State;
  pending: Pending<unknown> | null;
  bots: boolean[];
  /** Number of moves played. */
  version: number;
  /** Events of the latest moves, unfiltered. */
  log: { version: number; events: LoggedEvent[] }[];
  lastUsed: number;
  /** The waiting bot move, when bots play at a human pace. */
  botTimer?: NodeJS.Timeout | undefined;
  tokens: string[];
  /** Tail of the queue that keeps work on one table in order. */
  queue: Promise<unknown>;
}

export interface SeatView {
  game: { id: string; title: string };
  seat: Seat;
  bots: boolean[];
  version: number;
  /** Who decides now, or null when the game is over. */
  toMove: Seat | null;
  /** Legal moves; empty unless this seat decides. */
  options: unknown[];
  result: State["result"];
  view: unknown;
  /** What happened in the moves after the version the client asked about, as this seat may see it. */
  events: { version: number; events: GameEvent[] }[];
}

function serial<T>(table: Table, work: () => Promise<T>): Promise<T> {
  const run = table.queue.then(work);
  table.queue = run.catch(() => undefined);
  return run;
}

/** Plays one move; the table changes only if every sandbox call succeeds. */
async function play(table: Table, index: number): Promise<void> {
  const state = await table.sandbox.apply(table.state, index);
  const pending = await table.sandbox.pending(state);
  table.state = state;
  table.pending = pending;
  table.version++;
  table.log.push({ version: table.version, events: state.events });
  if (table.log.length > MAX_LOGGED_MOVES) table.log.shift();
}

/** The random bot: plays until a human has to decide or the game ends. */
async function playBots(table: Table): Promise<void> {
  for (let moves = 0; table.pending && table.bots[table.pending.seat]; moves++) {
    if (moves >= MAX_BOT_MOVES) throw new Error(`${table.meta.id}: bots did not finish`);
    await play(table, randomInt(table.pending.options.length));
    await yieldToEventLoop();
  }
}

export class Tables {
  readonly #limits: TableLimits;
  readonly #games = new Map<string, Promise<Game>>();
  readonly #tables = new Set<Table>();
  readonly #seats = new Map<string, { table: Table; seat: Seat }>();
  /** Tables being created, so that parallel requests cannot pass the cap. */
  #creating = 0;

  readonly #library: Library;

  constructor(limits: Partial<TableLimits> = {}, library: Library = NO_LIBRARY) {
    this.#limits = { ...DEFAULT_LIMITS, ...limits };
    this.#library = library;
  }

  /** Built-in games first, then the published generated ones. */
  async games(): Promise<Meta[]> {
    const entries = await readdir(new URL("./games/", import.meta.url), { withFileTypes: true });
    const ids = entries.filter((e) => e.isDirectory()).map((e) => e.name).sort();
    const builtIn = await Promise.all(ids.map(async (id) => (await this.#builtIn(id)).meta));
    const generated = this.#library.published();
    // A removed game frees its sandbox; tables that play it keep their own reference.
    const listed = new Set([...ids, ...generated.map((m) => m.id)]);
    for (const id of this.#games.keys()) if (!listed.has(id)) this.#games.delete(id);
    return [...builtIn, ...generated];
  }

  #builtIn(id: string): Promise<Game> {
    return this.#load(id, async () => {
      const sandbox = new Sandbox(await bundleGame(id));
      return { meta: await sandbox.meta(), sandbox };
    });
  }

  /** A generated game. Its meta was checked by the gates, so no untrusted code runs here. */
  #generated(meta: Meta): Promise<Game> {
    return this.#load(meta.id, async () => ({
      meta,
      sandbox: new Sandbox(await bundleSource(this.#library.source(meta.id))),
    }));
  }

  #load(id: string, load: () => Promise<Game>): Promise<Game> {
    let game = this.#games.get(id);
    if (!game) {
      game = load();
      this.#games.set(id, game);
      game.catch(() => this.#games.delete(id));
    }
    return game;
  }

  /** Lets the bots move: all at once without a delay, otherwise one move after each pause. */
  async #bots(table: Table): Promise<void> {
    const delay = this.#limits.botDelayMs;
    if (!delay) return playBots(table);
    if (table.botTimer || !table.pending || !table.bots[table.pending.seat]) return;
    table.botTimer = setTimeout(() => {
      serial(table, async () => {
        table.botTimer = undefined;
        if (!this.#tables.has(table) || !table.pending || !table.bots[table.pending.seat]) return;
        await play(table, randomInt(table.pending.options.length));
        await this.#bots(table);
      }).catch((error) => console.error(error)); // the next request tries again
    }, delay);
    table.botTimer.unref();
  }

  /** `bots[seat]` says who plays the seat. Returns the secret of every human seat. */
  async create(gameId: unknown, bots: unknown): Promise<{ seat: Seat; token: string }[]> {
    const known = await this.games();
    const meta = known.find((m) => m.id === gameId);
    if (!meta) throw new TableError(400, "Nie ma takiej gry.");
    const { min, max } = meta.players;
    if (!Array.isArray(bots) || bots.length < min || bots.length > max || bots.some((b) => typeof b !== "boolean")) {
      throw new TableError(400, `Ta gra wymaga od ${min} do ${max} graczy.`);
    }
    if (bots.every(Boolean)) throw new TableError(400, "Przy stole musi usiąść co najmniej jeden człowiek.");

    this.#sweep();
    if (this.#tables.size + this.#creating >= this.#limits.maxTables) {
      throw new TableError(503, "Wszystkie stoły są zajęte. Spróbuj później.");
    }
    this.#creating++;
    try {
      const generated = this.#library.published().find((m) => m.id === meta.id);
      let table: Table;
      try {
        const { sandbox } = await (generated ? this.#generated(generated) : this.#builtIn(meta.id));
        const state = await sandbox.create(bots.length, randomInt(2 ** 31));
        table = {
          meta,
          sandbox,
          state,
          pending: await sandbox.pending(state),
          bots: bots as boolean[],
          version: 0,
          log: [],
          lastUsed: 0,
          tokens: [],
          queue: Promise.resolve(),
        };
        // Inside the try: bots that move at once run the game code now.
        if (!this.#limits.botDelayMs) await playBots(table);
      } catch (error) {
        if (!generated) throw error;
        console.error(error);
        throw new TableError(500, "Ta gra jest uszkodzona i nie da się w nią zagrać.");
      }
      table.lastUsed = this.#limits.now();
      this.#tables.add(table);
      if (this.#limits.botDelayMs) await this.#bots(table);
      return table.bots.flatMap((bot, seat) => {
        if (bot) return [];
        const token = randomBytes(16).toString("base64url");
        table.tokens.push(token);
        this.#seats.set(token, { table, seat });
        return [{ seat, token }];
      });
    } finally {
      this.#creating--;
    }
  }

  /** What the holder of `token` sees, or null when nothing changed since version `since`. */
  async view(token: string, since?: number): Promise<SeatView | null> {
    const { table, seat } = this.#seat(token);
    return serial(table, async () => {
      await this.#bots(table); // resumes after a failed bot move
      return table.version === since ? null : this.#describe(table, seat, since);
    });
  }

  /** Plays `options[index]` as seen at `version`, then lets the bots answer. */
  async move(token: string, version: unknown, index: unknown): Promise<SeatView> {
    const { table, seat } = this.#seat(token);
    return serial(table, async () => {
      if (version !== table.version) throw new TableError(409, "Stan gry się zmienił. Spróbuj jeszcze raz.");
      if (table.pending?.seat !== seat) throw new TableError(409, "To nie twój ruch.");
      if (!Number.isInteger(index) || (index as number) < 0 || (index as number) >= table.pending.options.length) {
        throw new TableError(400, "Niedozwolony ruch.");
      }
      const since = table.version;
      await play(table, index as number);
      await this.#bots(table);
      return this.#describe(table, seat, since);
    });
  }

  async #describe(table: Table, seat: Seat, since?: number): Promise<SeatView> {
    const { meta, pending, bots, version, state, log } = table;
    return {
      game: { id: meta.id, title: meta.title },
      seat,
      bots,
      version,
      toMove: pending?.seat ?? null,
      options: pending?.seat === seat ? pending.options : [],
      result: state.result,
      view: await table.sandbox.view(state, seat),
      events:
        since === undefined
          ? []
          : log.filter((l) => l.version > since).map((l) => ({ version: l.version, events: eventsFor(l.events, seat) })),
    };
  }

  #seat(token: string): { table: Table; seat: Seat } {
    const entry = this.#seats.get(token);
    const now = this.#limits.now();
    if (entry && now - entry.table.lastUsed <= this.#limits.idleMs) {
      entry.table.lastUsed = now;
      return entry;
    }
    if (entry) this.#remove(entry.table);
    throw new TableError(404, "Ten stół nie istnieje albo wygasł.");
  }

  #sweep(): void {
    const now = this.#limits.now();
    for (const table of this.#tables) if (now - table.lastUsed > this.#limits.idleMs) this.#remove(table);
  }

  #remove(table: Table): void {
    clearTimeout(table.botTimer);
    for (const token of table.tokens) this.#seats.delete(token);
    this.#tables.delete(table);
  }
}
