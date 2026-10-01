import { z } from "zod";
import { hostErrorSchema } from "./host-error";
import { invokeCommand, isTauri } from "./tauri";

const completionSchema = z.object({
  content: z.string(),
  toolCalls: z.array(z.object({ id: z.string(), name: z.string(), arguments: z.unknown() })),
});

export interface AiCompletionRequest {
  baseUrl: string;
  model: string;
  system: string;
  messages: readonly { role: string; content: string; toolCalls?: readonly { id: string; name: string; arguments: unknown }[]; toolCallId?: string; name?: string }[];
  tools: readonly { name: string; description: string; parameters: unknown }[];
}

function providerError(cause: unknown): Error {
  const host = hostErrorSchema.safeParse(cause);
  const message = host.success ? host.data.message : "";
  if (message === "timeout") return new Error("timeout", { cause });
  if (message === "not_configured") return new Error("not_configured", { cause });
  return new Error("unavailable", { cause });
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

export async function aiCredentialConfigured(): Promise<boolean> {
  if (!isTauri()) return false;
  try {
    return z.boolean().parse(await invokeCommand<unknown>("ai_credential_status"));
  } catch (cause) {
    throw providerError(cause);
  }
}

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
