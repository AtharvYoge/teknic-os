import type { Language } from "@/i18n/languages";
import { confirmationFromUser } from "./confirmation";
import type { CopilotGateway } from "./context";
import { CopilotError } from "./errors";
import { executeTool, type TurnState } from "./executor";
import { systemPrompt } from "./prompts/system";
import type { AIProvider } from "./providers/provider";
import { toolDefinitions } from "./tools";
import type { Activity, ConfirmationCard, ConversationMessage, CopilotQuestion, NameMatch, PreviewCard } from "./types";

const MAX_ROUNDS = 4;

export interface CopilotSession {
  language: Language;
  messages: ConversationMessage[];
  activities: Activity[];
  preview: PreviewCard | null;
  confirmation: ConfirmationCard | null;
  question: CopilotQuestion | null;
  error: CopilotError | null;
  /** Last search in this conversation. Used only to refuse a silent pick. Not a price source. */
  customers: NameMatch[];
  products: NameMatch[];
}

export interface CopilotRuntime {
  gateway: CopilotGateway;
  provider: AIProvider;
}

export function emptySession(language: Language): CopilotSession {
  return {
    language,
    messages: [],
    activities: [],
    preview: null,
    confirmation: null,
    question: null,
    error: null,
    customers: [],
    products: [],
  };
}

function providerError(error: unknown): CopilotError {
  if (error instanceof CopilotError) return error;
  const message = error instanceof Error ? error.message : "";
  if (message === "timeout") return new CopilotError("PROVIDER_TIMEOUT", "copilot.timeout");
  if (message === "not_configured") return new CopilotError("NOT_CONFIGURED", "copilot.notConfigured");
  if (message === "unauthorized") return new CopilotError("PROVIDER_UNAVAILABLE", "copilot.failure.unauthorized");
  if (message === "address") return new CopilotError("PROVIDER_UNAVAILABLE", "copilot.failure.address");
  if (message === "rate_limited") return new CopilotError("PROVIDER_UNAVAILABLE", "copilot.failure.rate_limited");
  if (message === "store") return new CopilotError("PROVIDER_UNAVAILABLE", "copilot.failure.store");
  if (message === "unavailable") return new CopilotError("PROVIDER_UNAVAILABLE", "copilot.providerFailed");
  return new CopilotError("PROVIDER_FAILED", "copilot.providerFailed");
}

function activity(tool: string, done: boolean): Activity {
  return { id: `${tool}-${String(done)}`, labelKey: `copilot.activity.${tool}`, done };
}

function finish(session: CopilotSession, state: TurnState): CopilotSession {
  return { ...session, customers: [...state.customers], products: [...state.products] };
}

async function dispatch(session: CopilotSession, state: TurnState, provider: AIProvider): Promise<CopilotSession> {
  const next: CopilotSession = { ...session, activities: [...session.activities], messages: [...session.messages] };
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    let completion;
    try {
      completion = await provider.complete({
        language: session.language,
        system: systemPrompt(session.language),
        messages: next.messages,
        tools: toolDefinitions(),
      });
    } catch (error) {
      return finish({ ...next, error: providerError(error) }, state);
    }
    next.messages.push({ role: "assistant", content: completion.content, toolCalls: completion.toolCalls });
    if (completion.toolCalls.length === 0) return finish(next, state);
    for (const call of completion.toolCalls) {
      next.activities.push(activity(call.name, false));
      const outcome = await executeTool(call, state);
      next.activities.push(activity(call.name, true));
      if (outcome.kind === "error") {
        next.messages.push({ role: "tool", toolCallId: call.id, name: call.name, content: outcome.error.code });
        return finish({ ...next, error: outcome.error }, state);
      }
      if (outcome.kind === "question") {
        return finish({ ...next, question: { messageKey: outcome.messageKey, matches: outcome.matches } }, state);
      }
      if (outcome.kind === "confirmation") {
        return finish({ ...next, confirmation: outcome.confirmation }, state);
      }
      if (outcome.customers) state.customers = outcome.customers;
      if (outcome.products) state.products = outcome.products;
      if (outcome.preview) next.preview = outcome.preview;
      next.messages.push({
        role: "tool",
        toolCallId: call.id,
        name: call.name,
        content: JSON.stringify(outcome.value),
      });
    }
  }
  return finish(next, state);
}

/**
 * One user turn. A pending confirmation is accepted or declined from the user's own words,
 * before the provider is asked anything.
 */
export async function runTurn(session: CopilotSession, userText: string, runtime: CopilotRuntime): Promise<CopilotSession> {
  const cleared: CopilotSession = { ...session, error: null, question: null, activities: [] };
  const answer = session.confirmation ? confirmationFromUser(userText, session.language) : null;
  if (session.confirmation && answer === "no") {
    const messages: ConversationMessage[] = [...session.messages, { role: "user", content: userText }];
    return {
      ...cleared,
      confirmation: null,
      messages,
    };
  }
  if (session.confirmation && answer === "yes") {
    const pending = session.confirmation;
    const outcome = await executeTool(
      { id: "confirm", name: pending.tool, arguments: pending.args },
      { gateway: runtime.gateway, userText, customers: session.customers, products: session.products, confirmed: true },
    );
    const messages: ConversationMessage[] = [...session.messages, { role: "user", content: userText }];
    if (outcome.kind === "error") return { ...cleared, messages, confirmation: null, error: outcome.error };
    if (outcome.kind !== "result") return { ...cleared, messages, confirmation: null };
    return {
      ...cleared,
      messages,
      confirmation: null,
      preview: outcome.preview,
      activities: [activity(pending.tool, true)],
    };
  }
  const messages: ConversationMessage[] = [...session.messages, { role: "user", content: userText }];
  return dispatch(
    {
      ...cleared,
      confirmation: null,
      messages,
    },
    { gateway: runtime.gateway, userText, customers: [...session.customers], products: [...session.products], confirmed: false },
    runtime.provider,
  );
}
