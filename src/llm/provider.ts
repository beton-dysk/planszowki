// One interface for every model provider: a system prompt and user input go in,
// checked JSON comes out. No chat history: each call stands alone.
import { consoleLog, NO_USAGE, type CallLog, type Usage } from "./log.js";

export interface LlmRequest<T> {
  system: string;
  input: string;
  /** Checks the parsed JSON object and returns it typed; throws if it does not fit. */
  expect: (value: unknown) => T;
  /** Label for the token log. */
  purpose: string;
}

export interface LlmResult<T> {
  value: T;
  usage: Usage;
  model: string;
}

export interface Provider {
  readonly name: string;
  readonly model: string;
  /** False when the key is missing; complete() then rejects. */
  readonly available: boolean;
  complete<T>(request: LlmRequest<T>): Promise<LlmResult<T>>;
}

export type LlmErrorKind = "unavailable" | "timeout" | "failed" | "bad_reply";

export class LlmError extends Error {
  readonly kind: LlmErrorKind;
  /** Tokens the failed call still cost, when the provider reported them. */
  usage: Usage = NO_USAGE;

  constructor(kind: LlmErrorKind, message: string) {
    super(message);
    this.name = "LlmError";
    this.kind = kind;
  }
}

export const DEFAULT_TIMEOUT_MS = 120_000;

/** What a provider's transport returns: the raw reply and what it cost. */
export interface Reply {
  text: string;
  usage: Usage;
  /** Set when the provider reports the call as failed but still counts tokens. */
  failure?: string;
}

export type Send = (system: string, input: string) => Promise<Reply>;

/** Parses a reply that should be one JSON value, with or without a code fence. */
export function parseReply(text: string): unknown {
  const fenced = /^\s*```(?:json)?\s*\n([\s\S]*?)\n\s*```\s*$/.exec(text);
  return JSON.parse(fenced?.[1] ?? text);
}

/** Shared part of all providers: availability, parsing, checking and logging. */
export function createProvider(options: {
  name: string;
  model: string;
  available: boolean;
  send: Send;
  log?: CallLog;
}): Provider {
  const { name, model, available, send, log = consoleLog } = options;
  return {
    name,
    model,
    available,
    async complete<T>(request: LlmRequest<T>): Promise<LlmResult<T>> {
      if (!available) throw new LlmError("unavailable", `${name}: no API key`);
      const started = Date.now();
      let usage = NO_USAGE;
      const record = (error?: string): void => {
        const ms = Date.now() - started;
        log({ provider: name, model, purpose: request.purpose, ...usage, ms, ok: !error, ...(error ? { error } : {}) });
      };
      try {
        const reply = await send(request.system, request.input);
        usage = reply.usage;
        if (reply.failure) throw new LlmError("failed", `${name}: ${reply.failure}`);
        let value: T;
        try {
          value = request.expect(parseReply(reply.text));
        } catch (error) {
          throw new LlmError("bad_reply", `${name}: reply is not the expected JSON: ${(error as Error).message}`);
        }
        record();
        return { value, usage, model };
      } catch (error) {
        const known = error instanceof LlmError ? error : new LlmError("failed", `${name}: ${(error as Error).message}`);
        known.usage = usage;
        record(known.kind);
        throw known;
      }
    },
  };
}

/** A provider for tests: answers from a function or a list of reply texts. */
export function fakeProvider(
  replies: string[] | ((system: string, input: string) => string),
  log?: CallLog,
): Provider {
  const queue = Array.isArray(replies) ? [...replies] : undefined;
  return createProvider({
    name: "fake",
    model: "fake",
    available: true,
    ...(log ? { log } : {}),
    async send(system, input) {
      const text = queue ? queue.shift() : (replies as (s: string, i: string) => string)(system, input);
      if (text === undefined) throw new Error("no reply left");
      return { text, usage: { inputTokens: system.length + input.length, cachedInputTokens: 0, outputTokens: text.length } };
    },
  });
}
