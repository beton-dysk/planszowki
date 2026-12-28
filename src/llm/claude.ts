// Claude through the Claude Code CLI on the user's own plan. No shell: the user
// text goes in on stdin and the system prompt in a file.
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CallLog, Usage } from "./log.js";
import { createProvider, DEFAULT_TIMEOUT_MS, LlmError, type Provider, type Reply } from "./provider.js";

const DEFAULT_MODEL = "sonnet";
const MAX_OUTPUT = 4 * 1024 * 1024;

export interface ClaudeOptions {
  env?: NodeJS.ProcessEnv;
  /** Path of the CLI; tests point it at a stub. */
  command?: string;
  timeoutMs?: number;
  log?: CallLog;
  /** Overrides CLAUDE_MODEL for this provider. */
  model?: string;
  /** The CLI's reasoning effort: low, medium, high, xhigh or max. */
  effort?: string;
}

/** One CLI process at a time for the whole server: each one costs a few hundred MiB. */
let queue: Promise<unknown> = Promise.resolve();

function oneAtATime<T>(job: () => Promise<T>): Promise<T> {
  const next = queue.then(job, job);
  queue = next.catch(() => {});
  return next;
}

/** The child gets only what it needs, never the server's whole environment. */
function childEnv(env: NodeJS.ProcessEnv, token: string): NodeJS.ProcessEnv {
  return {
    PATH: env.PATH,
    HOME: env.HOME,
    CLAUDE_CODE_OAUTH_TOKEN: token,
    DISABLE_AUTOUPDATER: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  };
}

interface CliResult {
  type?: string;
  subtype?: string;
  is_error?: boolean;
  result?: string;
  usage?: {
    input_tokens?: number;
    cache_creation_input_tokens?: number;
    cache_read_input_tokens?: number;
    output_tokens?: number;
  };
}

function readResult(stdout: string): Reply {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new LlmError("failed", "claude: output is not JSON");
  }
  // Verbose setups print a list of events; the result is one of them.
  const result = (Array.isArray(parsed) ? parsed.find((event: CliResult) => event.type === "result") : parsed) as
    | CliResult
    | undefined;
  if (result?.type !== "result") throw new LlmError("failed", "claude: no result in the output");
  const u = result.usage ?? {};
  const usage: Usage = {
    inputTokens: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0),
    cachedInputTokens: u.cache_read_input_tokens ?? 0,
    outputTokens: u.output_tokens ?? 0,
  };
  if (result.is_error || typeof result.result !== "string") {
    return { text: "", usage, failure: `CLI reported ${result.subtype ?? "an error"}` };
  }
  return { text: result.result, usage };
}

export function claudeProvider(options: ClaudeOptions = {}): Provider {
  const { env = process.env, command = "claude", timeoutMs = DEFAULT_TIMEOUT_MS } = options;
  const token = env.CLAUDE_CODE_OAUTH_TOKEN ?? "";
  const model = options.model || env.CLAUDE_MODEL || DEFAULT_MODEL;

  async function run(system: string, input: string): Promise<Reply> {
    // Also the working directory, so the CLI finds no project files around it.
    const dir = await mkdtemp(join(tmpdir(), "llm-"));
    try {
      const promptFile = join(dir, "system.txt");
      await writeFile(promptFile, system, { mode: 0o600 });
      const args = [
        "-p",
        "--system-prompt-file", promptFile,
        "--tools", "",
        "--strict-mcp-config",
        "--disable-slash-commands",
        "--setting-sources", "",
        "--no-session-persistence",
        "--output-format", "json",
        "--model", model,
        ...(options.effort ? ["--effort", options.effort] : []),
      ];
      return await new Promise<Reply>((resolve, reject) => {
        // detached: its own process group, so a timeout also kills its children.
        const child = spawn(command, args, { cwd: dir, env: childEnv(env, token), detached: true });
        let stdout = "";
        let failure: LlmError | undefined;
        const stop = (error: LlmError): void => {
          failure ??= error;
          try {
            if (child.pid) process.kill(-child.pid, "SIGKILL");
          } catch {
            // Already gone.
          }
        };
        const timer = setTimeout(() => stop(new LlmError("timeout", `claude: no reply in ${timeoutMs} ms`)), timeoutMs);
        child.stdout.setEncoding("utf8");
        child.stdout.on("data", (chunk: string) => {
          stdout += chunk;
          if (stdout.length > MAX_OUTPUT) stop(new LlmError("failed", "claude: output too large"));
        });
        // Drained and dropped: it may quote the request or the token.
        child.stderr.resume();
        child.stdin.on("error", () => {});
        child.on("error", (error) => {
          failure ??= new LlmError("failed", `claude: cannot start (${(error as NodeJS.ErrnoException).code})`);
        });
        child.on("close", (code) => {
          clearTimeout(timer);
          if (failure) return reject(failure);
          try {
            // A failed run still prints a result with its token counts.
            resolve(readResult(stdout));
          } catch (error) {
            reject(code === 0 ? error : new LlmError("failed", `claude: exited with code ${code}`));
          }
        });
        child.stdin.end(input);
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  return createProvider({
    name: "claude",
    model,
    available: token !== "",
    send: (system, input) => oneAtATime(() => run(system, input)),
    ...(options.log ? { log: options.log } : {}),
  });
}
