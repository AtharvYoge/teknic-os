/** @vitest-environment jsdom */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppContextProvider } from "@/app/app-context";
import { createServices, type RuntimeInfo } from "@/app/services";
import { SessionProvider } from "@/app/session-context";
import type { AiCredentialStatus, SignedInUser } from "@/core/platform";
import type * as Platform from "@/core/platform";
import { createI18n } from "@/i18n";
import { createMigratedDatabase } from "@/test/database";

const credential = vi.fn<() => Promise<AiCredentialStatus>>();
const saveKey = vi.fn<(secret: string) => Promise<void>>();

vi.mock("@/core/platform", async (original) => ({
  ...(await original<typeof Platform>()),
  isTauri: () => true,
  aiCredentialStatus: () => credential(),
  aiCredentialSet: (secret: string) => saveKey(secret),
}));

const { AiSettingsPanel } = await import("./AiSettingsPanel");
const { providerHost, readinessOf } = await import("./ai-status");

const runtime: RuntimeInfo = {
  appVersion: "0.1.0",
  schemaVersion: 9,
  paths: {
    root: "C:\\TeknicOS",
    data: "C:\\TeknicOS\\data",
    databaseFile: "C:\\TeknicOS\\data\\teknic.db",
    documents: "C:\\TeknicOS\\documents",
    originals: "C:\\TeknicOS\\originals",
    generated: "C:\\TeknicOS\\generated",
    backups: "C:\\TeknicOS\\backups",
    logs: "C:\\TeknicOS\\logs",
    rootSource: "default",
  },
};

const person = (role: SignedInUser["role"]): SignedInUser => ({ id: "01ARZ3NDEKTSV4RRFFQ69G5FAV", username: role.toLowerCase(), displayName: role, role, active: true });

async function renderPanel(role: SignedInUser["role"], settings: { baseUrl?: string; model?: string } = {}) {
  const services = createServices(createMigratedDatabase());
  if (settings.baseUrl) await services.settings.set("ai.baseUrl", settings.baseUrl);
  if (settings.model) await services.settings.set("ai.model", settings.model);
  const i18n = await createI18n("en");
  render(
    <I18nextProvider i18n={i18n}>
      <AppContextProvider value={{ services, runtime }}>
        <SessionProvider value={{ user: person(role), signOut: () => undefined }}>
          <AiSettingsPanel />
        </SessionProvider>
      </AppContextProvider>
    </I18nextProvider>,
  );
  return services;
}

describe("Teknic AI readiness", () => {
  it("names the first thing the owner has to fix", () => {
    const ok = { keyConfigured: true, storeAvailable: true };
    expect(readinessOf("https://p.example.com/v1", "m", ok, false)).toBe("desktopOnly");
    expect(readinessOf("https://p.example.com/v1", "m", null, true)).toBe("loading");
    expect(readinessOf("https://p.example.com/v1", "m", { keyConfigured: false, storeAvailable: false }, true)).toBe("storeUnavailable");
    expect(readinessOf("", "m", ok, true)).toBe("missingAddress");
    expect(readinessOf("https://p.example.com/v1", " ", ok, true)).toBe("missingModel");
    expect(readinessOf("https://p.example.com/v1", "m", { keyConfigured: false, storeAvailable: true }, true)).toBe("missingKey");
    expect(readinessOf("https://p.example.com/v1", "m", ok, true)).toBe("ready");
  });

  it("shows only the provider host", () => {
    expect(providerHost("https://provider.example.com/v1/chat?token=abc")).toBe("provider.example.com");
    expect(providerHost("not a url")).toBe("");
  });
});

describe("AiSettingsPanel", () => {
  beforeEach(() => {
    credential.mockReset();
    saveKey.mockReset();
  });

  it("tells the owner what is missing on a fresh installation", async () => {
    credential.mockResolvedValue({ keyConfigured: false, storeAvailable: true });
    await renderPanel("OWNER");
    expect(await screen.findByText("Teknic AI needs a provider address.")).toBeInTheDocument();
    expect(screen.getByLabelText("Provider address")).toBeInTheDocument();
  });

  it("shows a configured provider without ever showing the key, and clears the key field after saving", async () => {
    credential.mockResolvedValue({ keyConfigured: true, storeAvailable: true });
    saveKey.mockResolvedValue();
    await renderPanel("OWNER", { baseUrl: "https://provider.example.com/v1", model: "sample-model" });
    expect(await screen.findByText("Teknic AI is configured.")).toBeInTheDocument();
    expect(screen.getByText("provider.example.com")).toBeInTheDocument();

    const user = userEvent.setup();
    const key = screen.getByLabelText("API key");
    await user.type(key, "secret-value");
    await user.click(screen.getByRole("button", { name: "Save key" }));
    expect(saveKey).toHaveBeenCalledWith("secret-value");
    expect(key).toHaveValue("");
    expect(screen.queryByText(/secret-value/)).not.toBeInTheDocument();
  });

  it("lets staff see the status but not change anything", async () => {
    credential.mockResolvedValue({ keyConfigured: false, storeAvailable: true });
    await renderPanel("STAFF");
    expect(await screen.findByText("Only the owner can change Teknic AI settings.")).toBeInTheDocument();
    expect(screen.queryByLabelText("Provider address")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("API key")).not.toBeInTheDocument();
  });
});
