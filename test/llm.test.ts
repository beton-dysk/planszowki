import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { claudeProvider } from "../src/llm/claude.js";
import type { CallRecord } from "../src/llm/log.js";
import { deepseekProvider, openaiProvider } from "../src/llm/openai.js";
import { fakeProvider, LlmError, type LlmErrorKind } from "../src/llm/provider.js";

const ask = {
  system: "Count.",
  input: "zażółć",
  purpose: "test",
  expect: (value: unknown): { n: number } => {
    const n = (value as { n?: unknown }).n;
    if (typeof n !== "number") throw new Error("n is not a number");
    return { n };
  },
};

const failsWith = (kind: LlmErrorKind) => (error: unknown) => error instanceof LlmError && error.kind === kind;

let dir = "";
let stub = "";

// A stand-in for the CLI. The input says what it should do.
const STUB = `#!${process.execPath}
const fs = require("node:fs");
let input = "";
process.stdin.on("data", (d) => (input += d));
process.stdin.on("end", () => {
  const args = process.argv.slice(2);
  const system = fs.readFileSync(args[args.indexOf("--system-prompt-file") + 1], "utf8");
  if (input === "hang") return setTimeout(() => {}, 60000);
  if (input === "crash") return process.exit(3);
  const log = __dirname + "/runs.log";
  fs.appendFileSync(log, "start\\n");
  setTimeout(() => {
    fs.appendFileSync(log, "end\\n");
    const text = JSON.stringify({ n: 1, args, system, input, env: process.env, cwd: process.cwd() });
    fs.writeFileSync(__dirname + "/seen.json", text);
    console.log(JSON.stringify({
      type: "result", subtype: input === "refuse" ? "error_max_turns" : "success", is_error: input === "refuse",
      result: "\`\`\`json\\n" + text + "\\n\`\`\`",
      usage: { input_tokens: 3, cache_creation_input_tokens: 5, cache_read_input_tokens: 7, output_tokens: 11 },
    }));
  }, 50);
});
`;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "llm-test-"));
  stub = join(dir, "claude.cjs");
  await writeFile(stub, STUB);
  await chmod(stub, 0o755);
});
after(() => rm(dir, { recursive: true, force: true }));

function claude(records: CallRecord[] = [], timeoutMs = 10_000) {
  return claudeProvider({
    env: { PATH: process.env.PATH, HOME: dir, CLAUDE_CODE_OAUTH_TOKEN: "tok", OPENAI_API_KEY: "other" },
    command: stub,
    timeoutMs,
    log: (r) => records.push(r),
  });
}

test("fake provider checks the JSON and logs each call", async () => {
  const records: CallRecord[] = [];
  const fake = fakeProvider(['{"n": 2}', '{"n": "two"}', "not json"], (r) => records.push(r));
  assert.deepEqual((await fake.complete(ask)).value, { n: 2 });
  await assert.rejects(fake.complete(ask), failsWith("bad_reply"));
  await assert.rejects(fake.complete(ask), failsWith("bad_reply"));
  await assert.rejects(fake.complete(ask), failsWith("failed"));
  assert.deepEqual(records.map((r) => [r.ok, r.purpose, r.outputTokens > 0]), [
    [true, "test", true],
    [false, "test", true],
    [false, "test", true],
    [false, "test", false],
  ]);
});

test("claude: fixed flags, stdin, a minimal environment and token counts", async () => {
  const records: CallRecord[] = [];
  const result = await claude(records).complete(ask);
  assert.deepEqual(result.value, { n: 1 });
  assert.deepEqual(result.usage, { inputTokens: 15, cachedInputTokens: 7, outputTokens: 11 });
  assert.equal(records[0]?.inputTokens, 15);

  const seen = JSON.parse(await readFile(join(dir, "seen.json"), "utf8"));
  const promptFile = seen.args[2];
  assert.deepEqual(seen.args, [
    "-p", "--system-prompt-file", promptFile, "--tools", "", "--strict-mcp-config", "--disable-slash-commands",
    "--setting-sources", "", "--no-session-persistence", "--output-format", "json", "--model", "sonnet",
  ]);
  assert.equal(seen.system, "Count.");
  assert.equal(seen.input, "zażółć");
  assert.equal(seen.env.CLAUDE_CODE_OAUTH_TOKEN, "tok");
  assert.equal(seen.env.OPENAI_API_KEY, undefined);
  await assert.rejects(readFile(promptFile), "the prompt file is removed");
});

test("claude: one process at a time", async () => {
  await rm(join(dir, "runs.log"), { force: true });
  const provider = claude();
  await Promise.all([provider.complete(ask), provider.complete(ask), claude().complete(ask)]);
  assert.equal(await readFile(join(dir, "runs.log"), "utf8"), "start\nend\n".repeat(3));
});

test("claude: timeout, crash and error results fail, and the queue goes on", async () => {
  const records: CallRecord[] = [];
  await assert.rejects(claude(records, 300).complete({ ...ask, input: "hang" }), failsWith("timeout"));
  await assert.rejects(claude(records).complete({ ...ask, input: "crash" }), failsWith("failed"));
  await assert.rejects(claude(records).complete({ ...ask, input: "refuse" }), failsWith("failed"));
  assert.deepEqual(records.map((r) => [r.error, r.outputTokens]), [["timeout", 0], ["failed", 0], ["failed", 11]]);
  assert.deepEqual((await claude().complete(ask)).value, { n: 1 });
});

test("a provider without its key is unavailable", async () => {
  for (const make of [claudeProvider, openaiProvider, deepseekProvider]) {
    const provider = make({ env: {} });
    assert.equal(provider.available, false);
    await assert.rejects(provider.complete(ask), failsWith("unavailable"));
  }
});

test("openai and deepseek: request, key and token counts", async () => {
  const requests: { url: string; init: RequestInit }[] = [];
  const reply = (usage: object): typeof fetch => async (url, init) => {
    requests.push({ url: String(url), init: init! });
    return Response.json({ choices: [{ message: { content: '{"n":4}' } }], usage });
  };
  const env = { OPENAI_API_KEY: "o-key", DEEPSEEK_API_KEY: "d-key" };
  const log = () => {};

  const a = await openaiProvider({
    env, log,
    fetch: reply({ prompt_tokens: 20, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 8 } }),
  }).complete(ask);
  const b = await deepseekProvider({
    env, log,
    fetch: reply({ prompt_tokens: 30, completion_tokens: 6, prompt_cache_hit_tokens: 9 }),
  }).complete(ask);

  assert.deepEqual(a.usage, { inputTokens: 20, cachedInputTokens: 8, outputTokens: 5 });
  assert.deepEqual(b.usage, { inputTokens: 30, cachedInputTokens: 9, outputTokens: 6 });
  assert.deepEqual(requests.map((r) => [new URL(r.url).host, (r.init.headers as Record<string, string>).authorization]), [
    ["api.openai.com", "Bearer o-key"],
    ["api.deepseek.com", "Bearer d-key"],
  ]);
  const sent = JSON.parse(requests[0]!.init.body as string);
  assert.equal(sent.messages[1].content, "zażółć");
  assert.equal(sent.response_format.type, "json_object");
});

test("openai: HTTP errors keep only the status, slow replies time out", async () => {
  const env = { OPENAI_API_KEY: "secret-key" };
  const log = () => {};
  const denied = openaiProvider({ env, log, fetch: async () => new Response("bad key secret-key", { status: 401 }) });
  await assert.rejects(denied.complete(ask), (e: Error) => e.message === "openai: HTTP 401");
  const slow = openaiProvider({
    env, log, timeoutMs: 20,
    fetch: (_url, init) => new Promise((_resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("no abort")), 5000);
      init!.signal!.addEventListener("abort", () => {
        clearTimeout(timer);
        reject(init!.signal!.reason);
      });
    }),
  });
  await assert.rejects(slow.complete(ask), failsWith("timeout"));
});
