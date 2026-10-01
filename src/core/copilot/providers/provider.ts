import type { Language } from "@/i18n/languages";
import { CopilotError } from "../errors";
import type { AICompletion, ConversationMessage } from "../types";

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: {
    type: "object";
    properties: Readonly<Record<string, unknown>>;
    required: readonly string[];
    additionalProperties: false;
  };
}

export interface CompletionRequest {
  language: Language;
  system: string;
  messages: readonly ConversationMessage[];
  tools: readonly ToolDefinition[];
}

/** One model vendor. The rest of the application depends on this interface, not on a vendor SDK. */
export interface AIProvider {
  complete(request: CompletionRequest): Promise<AICompletion>;
}

export function providerFailure(error: unknown): CopilotError {
  if (error instanceof CopilotError) return error;
  return new CopilotError("PROVIDER_FAILED", "copilot.providerFailed");
}
