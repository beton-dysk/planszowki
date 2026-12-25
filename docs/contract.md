# Rules contract

One game is one module, `src/games/<id>/rules.ts`, that exports `rules: Rules<Data, Move>` (types in `src/core/types.ts`). `src/discover.ts` finds every directory in `src/games/`, so adding a game edits no shared file. `src/games/example/` is a small complete example.

Code in `src/core` and `src/games` runs inside QuickJS: relative imports only, no Node or browser APIs. `tsconfig.pure.json` type-checks it without them as part of `npm test`.

## State

```ts
{ players, rng, stack: Frame[], result: Result | null, events: LoggedEvent[], data }
```

- Plain JSON only: no classes, `Map`, `Set`, functions, `undefined` or `NaN`.
- `data` belongs to the game. The other fields belong to the core.
- `stack` holds the steps still to do, the next one last. A frame is `{ kind, seat?, data? }`.
- All randomness comes from `fx` (`next`, `int`, `shuffle`), which advances `rng` in the state. Never use `Math.random` or `Date`, and keep no mutable variables outside the state.

## Module

| Member | Meaning |
|---|---|
| `meta` | `id` (the directory name), `title` and `description` (Polish), `players: { min, max }` |
| `setup(players, fx)` | Returns the initial `data` and pushes the first step |
| `frames` | All step kinds, by name |
| `view(state, seat)` | What the seat may see, including what is public at the end |
| `determinize(state, seat, random)` | Re-deals in place everything the seat cannot see; empty without hidden information |
| `invariants(state)` | `null`, or a description of what is broken (lost cards, negative stock) |

A step is one of:

- **decision**: `options(state, frame)` lists the legal moves (plain JSON) for `frame.seat`, and `apply(state, frame, move, fx)` plays one. An empty list skips the step.
- **automatic**: `run(state, frame, fx)`.

The core pops the frame before calling `apply` or `run`. `fx.push(a, b)` schedules `a` before `b`, above whatever is already on the stack. `fx.end(result)` finishes the game. A game that can go on forever needs its own turn limit and sets `result.capped`.

`options`, `view`, `invariants` must not change the state.

## Events

A move reports what happened with `fx.emit(event, secret?)`, so that it can be shown (and later animated) without comparing views.

```ts
fx.emit({ type: "move", seat, from: "deck", to: `hand:${seat}` }, { seats: [seat], data: { card } });
```

- `event` is plain JSON that **every seat** sees: `type`, optionally `seat` (who did it), and any other fields.
- A piece that travels is `type: "move"` with `from` and `to`, zone names of the game such as `bank`, `deck` or `hand:1`. Other types (`pass`, `offer`, `wave`) are up to the game.
- `secret.data` holds fields that only `secret.seats` get, merged into the event. `eventsFor(events, seat)` does that; `state.events` must never be sent to a seat as it is.
- A secret must not replace the whole event: the others still learn that something happened, so do not emit what they may not even know about.
- `state.events` holds the events of the latest move only (at most 200), including those of the automatic steps after it. `emit` copies its arguments. `create` reports no events.
- Events must not tell a seat more than its view before and after the move does. `view` must not read `state.events`.

## Core (`src/core/core.ts`)

| Function | Meaning |
|---|---|
| `create(rules, players, seed)` | New state, advanced to the first decision |
| `pending(rules, state)` | `{ seat, kind, options }`, or `null` when the game is over |
| `apply(rules, state, index)` | Plays `options[index]`, changing the state in place |
| `determinize(rules, state, seat, seed)` | A copy with hidden information and future randomness re-drawn, without events |
| `eventsFor(events, seat)` | The events as the seat may see them |
| `clone(value)` | JSON copy |

A game record is `(players, seed, move indexes)`. If `apply` throws, the state may be half changed: discard it, or apply to a clone.

## Generated games

A generated game is one TypeScript source of the same shape, as text. It is untrusted: the host never imports or evaluates it. `runGates(source)` (`src/gates/run.ts`) transpiles it, runs the checks below inside the sandbox and returns either the script to play (`new Sandbox(script)`) or one failure: `gate`, `message`, `players`, `seed`, `moves` and `fn` (e.g. `view`, `apply:play`).

- The only allowed import is `../../core/types.js`. `require` and `import()` with computed paths are rejected.
- The built-in objects are frozen and no globals can be added, so do not assign properties like `toString` or `constructor` on plain objects.
- `src/gates/bundle.ts` must transpile the source with `bundle: false`: a bundling build reads matching files from disk for `require("./" + x)`.
- Trusted code in the sandbox only uses the globals listed in `CAPTURED`: QuickJS lets `Object.defineProperty` rewrite a frozen global object.

### Scenario tests

Each confirmed scenario of a game card becomes a small test, run by `runScenarios(rules, [{ id, source }])` (`src/gates/scenarios.ts`) in the sandbox next to the rules. It is untrusted like them and follows the same import rule:

```ts
import type { ScenarioTest } from "../../core/types.js";

export const scenario: ScenarioTest = (t) => {
  const state = t.start(2); // optionally a seed: t.start(2, 7)
  state.data.bank.lapis = 3; // build the position
  t.play(state, (move) => move.type === "take"); // first legal move that matches
  const offered = t.pending(state)!.options.some((move) => move.type === "takeTwo" && move.color === "lapis");
  t.assert(!offered, "two tokens of a colour need four in the bank");
};
```

`t` has `start`, `pending`, `play`, `view` and `assert` (`ScenarioKit` in `src/core/types.ts`). A test must assert at least once. The first failing test is reported like any other gate failure, with gate `scenario`, or `error` / `timeout` when the rules or the sandbox failed.

### Bot games

`runBot(source)` (`src/gates/bot.ts`) lets a flat Monte Carlo bot (playouts on `determinize`d copies) play against random players in the sandbox. It reports the games played, the bot's win rate, the average length, and capped and unfinished games, within a time budget. It fails only when no game ends normally or one seat wins every game.

## Table API

`GET /api/seat?since=<version>` and `POST /api/seat/move` answer with `events: [{ version, events }]`: what this seat may see of each move after `since` (for a move: after the version it was played at, bot replies included). Without `since` the list is empty. A table remembers the last 1000 moves; `since=-1` returns all of them.

## Checks (`src/core/check.ts`)

`checkGame(rules)` returns a list of failures. For every supported player count it plays random games and checks that:

- each game ends with a result within the decision limit;
- the state stays plain JSON and `invariants` returns `null`;
- after `determinize` for a seat, its view (and its options, when it decides) are unchanged;
- when a move played in two positions that look alike to a seat leads to views that look alike, its events look alike too (a few re-deals per move, so a rare leak can slip through);
- reading functions leave the state unchanged;
- the same seed and moves give the same state.

`npm test` runs this over all discovered games. The hidden-information check is only as good as `determinize`: one that does nothing hides leaks, so it must re-deal every hidden item.
