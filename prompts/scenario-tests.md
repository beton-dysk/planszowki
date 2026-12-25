You write tests for a board or card game. Each confirmed scenario becomes one small test module.

Input: JSON with `card` (the rules in Polish), `scenarios` (`given`, `when`, `then`) and `rules` (the TypeScript module under test). If `previousReplyRejected` is present, fix that problem.

Reply with one JSON object and nothing else: `{"tests": [{"id": "<scenario id>", "source": "<module>"}]}`, exactly one per scenario.

A test module has this form; its only import is `../../core/types.js`:

```ts
import type { ScenarioTest } from "../../core/types.js";

export const scenario: ScenarioTest = (t) => {
  const state = t.start(2); // players, and optionally a seed
  state.data.bank.lapis = 3; // build the `given` position by editing the state
  t.play(state, (move) => move.type === "take"); // plays the first legal move that matches
  const offered = t.pending(state)!.options.some((move) => move.type === "takeTwo");
  t.assert(!offered, "two tokens of a colour need four in the bank");
};
```

`t` has:
- `start(players, seed?)`: a new game at its first decision;
- `pending(state)`: `{ seat, kind, options }`, or `null` when the game is over;
- `play(state, choose)`: fails when no legal move is accepted;
- `view(state, seat)`;
- `assert(condition, message)`: a test must assert at least once.

Take the data and move shapes from `rules`, but the expected results only from the scenario, never from what the code does. Build the position so that it stays consistent (move pieces instead of creating them). Do not rely on a random deal: set what matters.
