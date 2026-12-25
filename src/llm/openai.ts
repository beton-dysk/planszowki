// OpenAI and DeepSeek: the same chat completions protocol, different base URL.
import type { CallLog } from "./log.js";
import { createProvider, DEFAULT_TIMEOUT_MS, LlmError, type Provider } from "./provider.js";

export interface HttpOptions {
  env?: NodeJS.ProcessEnv;
  /** Tests pass a stub. */
  fetch?: typeof fetch;
  timeoutMs?: number;
  log?: CallLog;
}

interface Completion {
  choices?: { message?: { content?: string | null }; finish_reason?: string }[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number };
    prompt_cache_hit_tokens?: number;
  };
}

function compatible(name: string, url: string, key: string, model: string, options: HttpOptions): Provider {
  const { timeoutMs = DEFAULT_TIMEOUT_MS } = options;
  return createProvider({
    name,
    model,
    available: key !== "",
    ...(options.log ? { log: options.log } : {}),
    async send(system, input) {
      let body: Completion;
      try {
        const response = await (options.fetch ?? fetch)(url, {
          method: "POST",
          headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
          body: JSON.stringify({
            model,
            // JSON mode requires the word "JSON" in the messages.
            messages: [
              { role: "system", content: `${system}\n\nReply with one JSON object only.` },
              { role: "user", content: input },
            ],
            response_format: { type: "json_object" },
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        // The error body can echo parts of the key, so only the status is kept.
        if (!response.ok) throw new LlmError("failed", `${name}: HTTP ${response.status}`);
        body = (await response.json()) as Completion;
      } catch (error) {
        if ((error as Error).name === "TimeoutError") {
          throw new LlmError("timeout", `${name}: no reply in ${timeoutMs} ms`);
        }
        throw error;
      }
      const choice = body.choices?.[0];
      const usage = {
        inputTokens: body.usage?.prompt_tokens ?? 0,
        cachedInputTokens: body.usage?.prompt_tokens_details?.cached_tokens ?? body.usage?.prompt_cache_hit_tokens ?? 0,
        outputTokens: body.usage?.completion_tokens ?? 0,
      };
      const text = choice?.message?.content;
      if (!text) return { text: "", usage, failure: `empty reply (${choice?.finish_reason ?? "no choice"})` };
      return { text, usage };
    },
  });
}

export function openaiProvider(options: HttpOptions = {}): Provider {
  const env = options.env ?? process.env;
  return compatible(
    "openai",
    "https://api.openai.com/v1/chat/completions",
    env.OPENAI_API_KEY ?? "",
    env.OPENAI_MODEL || "gpt-5.4-mini",
    options,
  );
}

export function deepseekProvider(options: HttpOptions = {}): Provider {
  const env = options.env ?? process.env;
  return compatible(
    "deepseek",
    "https://api.deepseek.com/chat/completions",
    env.DEEPSEEK_API_KEY ?? "",
    env.DEEPSEEK_MODEL || "deepseek-v4-flash",
    options,
  );
}
