// Game tables in memory. All rules run in the sandbox; a seat only ever gets its own view and options.
import { randomBytes, randomInt } from "node:crypto";
import { readdir } from "node:fs/promises";
import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import { eventsFor, type Pending } from "./core/core.js";
import type { GameEvent, LoggedEvent, Meta, Seat, State } from "./core/types.js";
import { bundleGame } from "./sandbox/bundle.js";
import { Sandbox } from "./sandbox/sandbox.js";

/** Bot moves made for one request before giving up; far above the longest real game. */
const MAX_BOT_MOVES = 10_000;
/** Moves whose events a table remembers. */
const MAX_LOGGED_MOVES = 100;

export interface TableLimits {
  maxTables: number;
  /** A table nobody has asked about for this long is removed. */
  idleMs: number;
  now: () => number;
}

const DEFAULT_LIMITS: TableLimits = { maxTables: 100, idleMs: 2 * 60 * 60 * 1000, now: Date.now };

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
  readonly #games = new Map<string, Promise<{ meta: Meta; sandbox: Sandbox }>>();
  readonly #tables = new Set<Table>();
  readonly #seats = new Map<string, { table: Table; seat: Seat }>();
  /** Tables being created, so that parallel requests cannot pass the cap. */
  #creating = 0;

  constructor(limits: Partial<TableLimits> = {}) {
    this.#limits = { ...DEFAULT_LIMITS, ...limits };
  }

  async games(): Promise<Meta[]> {
    const entries = await readdir(new URL("./games/", import.meta.url), { withFileTypes: true });
    const ids = entries.filter((e) => e.isDirectory()).map((e) => e.name).sort();
    return Promise.all(ids.map(async (id) => (await this.#game(id)).meta));
  }

  #game(id: string): Promise<{ meta: Meta; sandbox: Sandbox }> {
    let game = this.#games.get(id);
    if (!game) {
      game = bundleGame(id).then(async (script) => {
        const sandbox = new Sandbox(script);
        return { meta: await sandbox.meta(), sandbox };
      });
      this.#games.set(id, game);
      game.catch(() => this.#games.delete(id));
    }
    return game;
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
      const { sandbox } = await this.#game(meta.id);
      const state = await sandbox.create(bots.length, randomInt(2 ** 31));
      const table: Table = {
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
      await playBots(table);
      table.lastUsed = this.#limits.now();
      this.#tables.add(table);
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
      await playBots(table); // resumes after a failed bot move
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
      await playBots(table);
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
    for (const token of table.tokens) this.#seats.delete(token);
    this.#tables.delete(table);
  }
}
