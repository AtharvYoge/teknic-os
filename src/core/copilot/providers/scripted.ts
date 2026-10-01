import type { AICompletion } from "../types";
import type { AIProvider, CompletionRequest } from "./provider";

export type ScriptStep = AICompletion | ((request: CompletionRequest) => AICompletion);

/** Deterministic stand-in. Tests use this. It never calls a network. */
export function scriptedProvider(steps: readonly ScriptStep[]): AIProvider {
  let index = 0;
  return {
    complete(request: CompletionRequest) {
      const step = steps[index];
      index += 1;
      if (!step) return Promise.resolve({ content: "", toolCalls: [] });
      return Promise.resolve(typeof step === "function" ? step(request) : step);
    },
  };
}

export function failingProvider(kind: "timeout" | "unavailable" | "malformed"): AIProvider {
  return {
    complete() {
      if (kind === "timeout") return Promise.reject(new Error("timeout"));
      if (kind === "unavailable") return Promise.reject(new Error("unavailable"));
      return Promise.resolve({ content: "", toolCalls: [{ id: "bad", name: "add_document_line", arguments: "not-json" }] });
    },
  };
}
