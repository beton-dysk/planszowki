// Generates a game from a card file with a chosen provider, to compare providers.
//
//   npm run build && node dist/scripts/generate.js <card.json> [--provider claude] [--repairs 4] [--out dir]
//
// Keys and models come from the environment, as for the server. With --out the rules,
// the tests and a summary are written there; generated code is never run directly.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { validateCard, type GameCard } from "../src/elicit/card.js";
import { generateGame, MAX_REPAIRS } from "../src/generate/generate.js";
import { claudeProvider } from "../src/llm/claude.js";
import { deepseekProvider, openaiProvider } from "../src/llm/openai.js";

/** Writing a whole game takes much longer than an interview step. */
const TIMEOUT_MS = 10 * 60_000;

const PROVIDERS = { claude: claudeProvider, openai: openaiProvider, deepseek: deepseekProvider };

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    provider: { type: "string", default: "claude" },
    repairs: { type: "string", default: String(MAX_REPAIRS) },
    out: { type: "string" },
  },
});

function stop(message: string): never {
  console.error(message);
  process.exit(2);
}

const [cardPath] = positionals;
if (!cardPath || !Object.hasOwn(PROVIDERS, values.provider)) {
  stop(`usage: generate <card.json> [--provider ${Object.keys(PROVIDERS).join("|")}] [--repairs n] [--out dir]`);
}
const maxRepairs = Number(values.repairs);
if (!Number.isInteger(maxRepairs) || maxRepairs < 0) stop("--repairs takes a whole number");

const card = JSON.parse(await readFile(cardPath, "utf8")) as GameCard;
const problems = validateCard(card);
if (problems.length) stop(`not a game card:\n${problems.slice(0, 10).join("\n")}`);

const provider = PROVIDERS[values.provider as keyof typeof PROVIDERS]({ timeoutMs: TIMEOUT_MS, log: () => {} });
if (!provider.available) stop(`${provider.name}: no API key in the environment`);

const started = Date.now();
const seconds = () => Math.round((Date.now() - started) / 1000);
const result = await generateGame(provider, card, {
  maxRepairs,
  onProgress({ stage, status, attempt, usage, gate, message }) {
    if (status === "start") return;
    const detail = message ? ` ${gate ?? ""} ${message.replaceAll("\n", " | ").slice(0, 200)}` : "";
    console.log(`${seconds()}s #${attempt} ${stage} ${status} in=${usage.inputTokens} out=${usage.outputTokens}${detail}`);
  },
});

const { attempts, repairs, rewrites, calls, usage } = result;
const summary = {
  provider: provider.name,
  model: provider.model,
  ok: result.ok,
  seconds: seconds(),
  attempts,
  repairs,
  rewrites,
  calls,
  ...usage,
  ...(result.ok ? { bot: result.bot } : { reason: result.reason }),
};
console.log(JSON.stringify(summary));

if (values.out) {
  await mkdir(values.out, { recursive: true });
  await writeFile(join(values.out, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
  if (result.source !== null) await writeFile(join(values.out, "rules.ts"), result.source);
  if (result.ok) {
    // Scenario ids come from the card file, so they do not name files.
    for (const [i, test] of result.tests.entries()) {
      await writeFile(join(values.out, `scenario-${i + 1}.ts`), test.source);
    }
  }
}
process.exitCode = result.ok ? 0 : 1;
