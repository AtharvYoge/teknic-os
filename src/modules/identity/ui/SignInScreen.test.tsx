/** @vitest-environment jsdom */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppContextProvider } from "@/app/app-context";
import { createServices, type RuntimeInfo } from "@/app/services";
import type { SignedInUser } from "@/core/platform";
import type * as Platform from "@/core/platform";
import { createI18n } from "@/i18n";
import { createMigratedDatabase } from "@/test/database";

const authLogin = vi.fn<(username: string, password: string, remember?: boolean) => Promise<SignedInUser>>();
const authRecover = vi.fn<(username: string, key: string, next: string) => Promise<{ user: SignedInUser; recoveryKey: string }>>();
const authSetupOwner = vi.fn<(name: string, username: string, password: string) => Promise<{ user: SignedInUser; recoveryKey: string }>>();

vi.mock("@/core/platform", async (original) => ({
  ...(await original<typeof Platform>()),
  authLogin: (username: string, password: string, remember?: boolean) => authLogin(username, password, remember),
  authRecover: (username: string, key: string, next: string) => authRecover(username, key, next),
  authSetupOwner: (name: string, username: string, password: string) => authSetupOwner(name, username, password),
}));

const { SignInScreen } = await import("./SignInScreen");
const { AuthFailure } = await import("@/core/platform");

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

const owner: SignedInUser = { id: "01ARZ3NDEKTSV4RRFFQ69G5FAV", username: "owner", displayName: "Sample Owner", role: "OWNER", active: true };

async function renderScreen(setup: boolean, failSave = false) {
  const services = createServices(createMigratedDatabase());
  if (failSave) {
    services.settings.set = () => Promise.reject(new Error("locked"));
  }
  const i18n = await createI18n("en");
  const onSignedIn = vi.fn<(user: SignedInUser) => void>();
  render(
    <I18nextProvider i18n={i18n}>
      <AppContextProvider value={{ services, runtime }}>
        <SignInScreen setup={setup} onSignedIn={onSignedIn} />
      </AppContextProvider>
    </I18nextProvider>,
  );
  return { services, i18n, onSignedIn };
}

describe("SignInScreen", () => {
  beforeEach(() => {
    authLogin.mockReset();
    authRecover.mockReset();
    authSetupOwner.mockReset();
  });

  it("switches between English and Marathi before anyone signs in, and remembers the choice", async () => {
    const { services, i18n } = await renderScreen(false);
    const user = userEvent.setup();
    expect(screen.getByRole("heading", { name: "Sign in" })).toBeInTheDocument();

    await user.click(screen.getByRole("radio", { name: "मराठी" }));
    expect(await screen.findByRole("heading", { name: "प्रवेश" })).toBeInTheDocument();
    expect(i18n.resolvedLanguage).toBe("mr");
    expect(await services.settings.get("ui.language")).toBe("mr");

    await user.click(screen.getByRole("radio", { name: "English" }));
    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeInTheDocument();
    expect(await services.settings.get("ui.language")).toBe("en");
  });

  it("switches the language on the owner setup screen even if the choice cannot be saved", async () => {
    await renderScreen(true, true);
    const user = userEvent.setup();
    expect(screen.getByRole("heading", { name: "Create the owner" })).toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: "मराठी" }));
    expect(await screen.findByRole("heading", { name: "मालक तयार करा" })).toBeInTheDocument();
  });

  it("keeps the user signed in only when they tick the box", async () => {
    const { onSignedIn } = await renderScreen(false);
    const user = userEvent.setup();
    authLogin.mockResolvedValue(owner);
    const remember = screen.getByRole("checkbox", { name: "Keep me signed in on this computer" });
    expect(remember).not.toBeChecked();

    await user.type(screen.getByLabelText("Username"), "owner");
    await user.type(screen.getByLabelText("Password"), "pass phrase");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(authLogin).toHaveBeenLastCalledWith("owner", "pass phrase", false);
    expect(onSignedIn).toHaveBeenCalledWith(owner);

    await user.click(remember);
    await user.type(screen.getByLabelText("Password"), "pass phrase");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(authLogin).toHaveBeenLastCalledWith("owner", "pass phrase", true);
  });

  it("shows the recovery key once after setup and continues only after it is written down", async () => {
    const { onSignedIn } = await renderScreen(true);
    const user = userEvent.setup();
    authSetupOwner.mockResolvedValue({ user: owner, recoveryKey: "ABCD-EFGH-JKMN-PQRS" });
    await user.type(screen.getByLabelText("Name"), "Sample Owner");
    await user.type(screen.getByLabelText("Username"), "owner");
    await user.type(screen.getByLabelText("Password"), "pass phrase");
    await user.click(screen.getByRole("button", { name: "Create owner" }));

    expect(await screen.findByTestId("recovery-key")).toHaveTextContent("ABCD-EFGH-JKMN-PQRS");
    const next = screen.getByRole("button", { name: "Continue" });
    expect(next).toBeDisabled();
    expect(onSignedIn).not.toHaveBeenCalled();
    await user.click(screen.getByRole("checkbox", { name: "I have written down the recovery key" }));
    await user.click(next);
    expect(onSignedIn).toHaveBeenCalledWith(owner);
  });

  it("resets a forgotten owner password with the recovery key and shows the replacement key", async () => {
    const { onSignedIn } = await renderScreen(false);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Forgot password?" }));
    expect(screen.getByRole("heading", { name: "Reset the owner password" })).toBeInTheDocument();
    expect(screen.getByText("Staff who forget their password ask the owner to set a new one.")).toBeInTheDocument();

    authRecover.mockRejectedValueOnce(new AuthFailure("recovery"));
    await user.type(screen.getByLabelText("Username"), "owner");
    await user.type(screen.getByLabelText("Recovery key"), "WRONG");
    await user.type(screen.getByLabelText("New password"), "new pass phrase");
    await user.click(screen.getByRole("button", { name: "Reset password" }));
    expect(await screen.findByText("The username or recovery key is wrong.")).toBeInTheDocument();

    authRecover.mockResolvedValueOnce({ user: owner, recoveryKey: "NEW0-KEY0-AAAA-BBBB" });
    await user.clear(screen.getByLabelText("Recovery key"));
    await user.type(screen.getByLabelText("Recovery key"), "ABCD-EFGH-JKMN-PQRS");
    await user.type(screen.getByLabelText("New password"), "new pass phrase");
    await user.click(screen.getByRole("button", { name: "Reset password" }));
    expect(authRecover).toHaveBeenLastCalledWith("owner", "ABCD-EFGH-JKMN-PQRS", "new pass phrase");
    expect(await screen.findByTestId("recovery-key")).toHaveTextContent("NEW0-KEY0-AAAA-BBBB");
    await user.click(screen.getByRole("checkbox", { name: "I have written down the recovery key" }));
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(onSignedIn).toHaveBeenCalledWith(owner);
  });
});
