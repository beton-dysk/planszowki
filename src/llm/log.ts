// One line of JSON per model call, so token use can be read from the container log.

export interface Usage {
  /** All prompt tokens, cached ones included. */
  inputTokens: number;
  /** The part of inputTokens served from the provider's prompt cache. */
  cachedInputTokens: number;
  outputTokens: number;
}

export interface CallRecord extends Usage {
  provider: string;
  model: string;
  /** What the call was for, e.g. "questions" or "repair". */
  purpose: string;
  ms: number;
  ok: boolean;
  /** Error kind of a failed call. Never the provider's message. */
  error?: string;
}

export type CallLog = (record: CallRecord) => void;

export const NO_USAGE: Usage = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 };

export const consoleLog: CallLog = (record) => {
  console.log(JSON.stringify({ event: "llm_call", time: new Date().toISOString(), ...record }));
};
