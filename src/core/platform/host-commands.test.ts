import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCommand = vi.fn<(command: string, args?: Record<string, unknown>) => Promise<unknown>>();
vi.mock("./tauri", () => ({
  invokeCommand: (command: string, args?: Record<string, unknown>) => invokeCommand(command, args),
  isTauri: () => true,
}));

const { aiCredentialStatus, aiCredentialSet, aiFailureOf } = await import("./ai");
const { AuthFailure, authLogin, authRecover } = await import("./auth");
const { StorageFailure, moveDataFolder } = await import("./storage");

const hostError = (message: string) => ({ kind: "invalidArgument", message });
const user = { id: "01ARZ3NDEKTSV4RRFFQ69G5FAV", username: "owner", displayName: "Sample Owner", role: "OWNER", active: true };

describe("Teknic AI host commands", () => {
  beforeEach(() => {
    invokeCommand.mockReset();
  });

  it("maps every host failure to a safe category and nothing else", () => {
    for (const code of ["not_configured", "unauthorized", "address", "rate_limited", "timeout", "store", "unavailable"]) {
      expect(aiFailureOf(hostError(code))).toBe(code);
      expect(aiFailureOf(new Error(code))).toBe(code);
    }
    expect(aiFailureOf(hostError("auth.forbidden: owner only"))).toBe("forbidden");
    expect(aiFailureOf(hostError("provider said: invalid key sk-123"))).toBe("unavailable");
    expect(aiFailureOf("weird")).toBe("unavailable");
  });

  it("reports whether a key is saved without returning the key", async () => {
    invokeCommand.mockResolvedValue({ keyConfigured: true, storeAvailable: true });
    expect(await aiCredentialStatus()).toEqual({ keyConfigured: true, storeAvailable: true });
    expect(invokeCommand).toHaveBeenCalledWith("ai_credential_status", undefined);
  });

  it("reports a staff attempt to save the key as forbidden", async () => {
    invokeCommand.mockRejectedValue(hostError("auth.forbidden: owner only"));
    await expect(aiCredentialSet("secret")).rejects.toThrow("forbidden");
  });
});

describe("sign-in host commands", () => {
  beforeEach(() => {
    invokeCommand.mockReset();
  });

  it("passes the keep-signed-in choice, off by default", async () => {
    invokeCommand.mockResolvedValue(user);
    await authLogin("owner", "pass phrase");
    expect(invokeCommand).toHaveBeenLastCalledWith("auth_login", { username: "owner", password: "pass phrase", remember: false });
    await authLogin("owner", "pass phrase", true);
    expect(invokeCommand).toHaveBeenLastCalledWith("auth_login", { username: "owner", password: "pass phrase", remember: true });
  });

  it("returns the new recovery key after recovery and maps a wrong key", async () => {
    invokeCommand.mockResolvedValueOnce({ user, recoveryKey: "ABCD-EFGH" });
    expect(await authRecover("owner", "OLD-KEY", "new pass phrase")).toEqual({ user, recoveryKey: "ABCD-EFGH" });
    invokeCommand.mockRejectedValueOnce(hostError("auth.recovery: wrong"));
    const failure = await authRecover("owner", "bad", "new pass phrase").catch((cause: unknown) => cause);
    expect(failure).toBeInstanceOf(AuthFailure);
    expect(failure).toMatchObject({ code: "recovery" });
  });
});

describe("data folder move", () => {
  beforeEach(() => {
    invokeCommand.mockReset();
  });

  it("returns the host's report", async () => {
    const report = { previousRoot: "C:\\old", newRoot: "D:\\new", filesCopied: 4, bytesCopied: 1024 };
    invokeCommand.mockResolvedValue(report);
    expect(await moveDataFolder("D:\\new")).toEqual(report);
    expect(invokeCommand).toHaveBeenCalledWith("storage_move", { destination: "D:\\new" });
  });

  it("maps refusals to codes the page can explain", async () => {
    const cases: [string, string][] = [
      ["storage.destination: the folder is not empty", "destination"],
      ["storage.space: not enough", "space"],
      ["storage.verify: hash mismatch", "verify"],
      ["storage.environment: set by variable", "environment"],
      ["auth.forbidden: owner only", "forbidden"],
      ["disk exploded", "failed"],
    ];
    for (const [message, code] of cases) {
      invokeCommand.mockRejectedValueOnce(hostError(message));
      const failure = await moveDataFolder("D:\\new").catch((cause: unknown) => cause);
      expect(failure).toBeInstanceOf(StorageFailure);
      expect(failure).toMatchObject({ code });
    }
  });
});
