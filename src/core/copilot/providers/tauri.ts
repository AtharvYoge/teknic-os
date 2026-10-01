import { completeAi, type AiCompletionRequest } from "@/core/platform/ai";
import type { AIProvider, CompletionRequest } from "./provider";

/** Talks to whatever OpenAI-compatible endpoint the installation configured. The key never reaches this file. */
export function tauriAiProvider(settings: { baseUrl: string; model: string }): AIProvider {
  return {
    async complete(request: CompletionRequest) {
      if (settings.baseUrl.trim() === "" || settings.model.trim() === "") throw new Error("not_configured");
      const payload: AiCompletionRequest = {
        baseUrl: settings.baseUrl,
        model: settings.model,
        system: request.system,
        messages: request.messages.map((message) =>
          message.role === "assistant"
            ? { role: message.role, content: message.content, toolCalls: message.toolCalls }
            : message.role === "tool"
              ? { role: message.role, content: message.content, toolCallId: message.toolCallId, name: message.name }
              : { role: message.role, content: message.content },
        ),
        tools: request.tools.map((tool) => ({ name: tool.name, description: tool.description, parameters: tool.parameters })),
      };
      return completeAi(payload);
    },
  };
}
