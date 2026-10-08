import { z } from "zod";
import { hostErrorSchema } from "./host-error";
import { invokeCommand, isTauri } from "./tauri";

const completionSchema = z.object({
  content: z.string(),
  toolCalls: z.array(z.object({ id: z.string(), name: z.string(), arguments: z.unknown() })),
});

const credentialStatusSchema = z.object({ keyConfigured: z.boolean(), storeAvailable: z.boolean() });
export type AiCredentialStatus = z.infer<typeof credentialStatusSchema>;

export interface AiCompletionRequest {
  baseUrl: string;
  model: string;
  system: string;
  messages: readonly { role: string; content: string; toolCalls?: readonly { id: string; name: string; arguments: unknown }[]; toolCallId?: string; name?: string }[];
  tools: readonly { name: string; description: string; parameters: unknown }[];
}

/**
 * Safe failure categories from the Rust host. The provider's own message never reaches the page,
 * because it can echo the key.
 */
export const AI_FAILURES = ["not_configured", "unauthorized", "address", "rate_limited", "timeout", "store", "forbidden", "unavailable"] as const;
export type AiFailure = (typeof AI_FAILURES)[number];

export function aiFailureOf(cause: unknown): AiFailure {
  if (cause instanceof Error && (AI_FAILURES as readonly string[]).includes(cause.message)) return cause.message as AiFailure;
  const host = hostErrorSchema.safeParse(cause);
  const message = host.success ? host.data.message : "";
  if (message.startsWith("auth.forbidden")) return "forbidden";
  return (AI_FAILURES as readonly string[]).includes(message) ? (message as AiFailure) : "unavailable";
}

function providerError(cause: unknown): Error {
  return new Error(aiFailureOf(cause), { cause });
}

/** Desktop-only. The API key is read inside the Rust host and is not part of this payload. */
export async function completeAi(request: AiCompletionRequest): Promise<z.infer<typeof completionSchema>> {
  if (!isTauri()) throw new Error("not_configured");
  try {
    return completionSchema.parse(await invokeCommand<unknown>("ai_complete", { request }));
  } catch (cause) {
    if (cause instanceof z.ZodError) throw new Error("unavailable", { cause });
    throw providerError(cause);
  }
}

/** Whether a key is saved (never the key) and whether the OS credential store answered. */
export async function aiCredentialStatus(): Promise<AiCredentialStatus> {
  if (!isTauri()) return { keyConfigured: false, storeAvailable: false };
  try {
    return credentialStatusSchema.parse(await invokeCommand<unknown>("ai_credential_status"));
  } catch (cause) {
    throw providerError(cause);
  }
}

export async function aiCredentialConfigured(): Promise<boolean> {
  return (await aiCredentialStatus()).keyConfigured;
}

/** Owner only (checked in Rust). The key goes to the OS credential store and is not returned. */
export async function aiCredentialSet(secret: string): Promise<void> {
  if (!isTauri()) throw new Error("not_configured");
  try {
    await invokeCommand<unknown>("ai_credential_set", { secret });
  } catch (cause) {
    throw providerError(cause);
  }
}

export async function aiCredentialClear(): Promise<void> {
  if (!isTauri()) throw new Error("not_configured");
  try {
    await invokeCommand<unknown>("ai_credential_clear");
  } catch (cause) {
    throw providerError(cause);
  }
}
