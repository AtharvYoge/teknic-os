import { useEffect, useState } from "react";
import { useServices } from "@/app/app-context";
import { aiCredentialStatus, isTauri, type AiCredentialStatus } from "@/core/platform";

/** Why Teknic AI cannot answer yet, in the order the owner has to fix it. */
export type AiReadiness = "loading" | "desktopOnly" | "storeUnavailable" | "missingAddress" | "missingModel" | "missingKey" | "ready";

export interface AiStatus {
  readiness: AiReadiness;
  baseUrl: string;
  model: string;
  /** Host name only, for display. Never a path, query or credential. */
  providerHost: string;
}

export function providerHost(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return "";
  }
}

export function readinessOf(baseUrl: string, model: string, credential: AiCredentialStatus | null, desktop: boolean): AiReadiness {
  if (!desktop) return "desktopOnly";
  if (credential === null) return "loading";
  if (!credential.storeAvailable) return "storeUnavailable";
  if (baseUrl.trim() === "") return "missingAddress";
  if (model.trim() === "") return "missingModel";
  if (!credential.keyConfigured) return "missingKey";
  return "ready";
}

/** Reads the saved provider settings and asks Rust whether a key exists. `version` re-reads after a save. */
export function useAiStatus(version = 0): AiStatus {
  const { settings } = useServices();
  const [values, setValues] = useState<{ baseUrl: string; model: string; credential: AiCredentialStatus | null }>({
    baseUrl: "",
    model: "",
    credential: null,
  });

  useEffect(() => {
    let live = true;
    const missing: AiCredentialStatus = { keyConfigured: false, storeAvailable: false };
    void Promise.all([
      settings.get("ai.baseUrl").catch(() => ""),
      settings.get("ai.model").catch(() => ""),
      isTauri() ? aiCredentialStatus().catch(() => missing) : Promise.resolve(missing),
    ]).then(([baseUrl, model, credential]) => {
      if (live) setValues({ baseUrl, model, credential });
    });
    return () => {
      live = false;
    };
  }, [settings, version]);

  return {
    readiness: readinessOf(values.baseUrl, values.model, values.credential, isTauri()),
    baseUrl: values.baseUrl,
    model: values.model,
    providerHost: providerHost(values.baseUrl),
  };
}
