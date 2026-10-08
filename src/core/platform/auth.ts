import { z } from "zod";
import { hostErrorSchema } from "./host-error";
import { invokeCommand, isTauri } from "./tauri";

export const signedInUserSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  username: z.string(),
  role: z.enum(["OWNER", "STAFF"]),
  active: z.boolean(),
});

export const authStatusSchema = z.object({
  setupRequired: z.boolean(),
  user: signedInUserSchema.nullable(),
});

export const listedUserSchema = signedInUserSchema.extend({
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type SignedInUser = z.infer<typeof signedInUserSchema>;
export type AuthStatus = z.infer<typeof authStatusSchema>;
export type ListedUser = z.infer<typeof listedUserSchema>;

export const recoveredSchema = z.object({ user: signedInUserSchema, recoveryKey: z.string().min(1) });
export type WithRecoveryKey = z.infer<typeof recoveredSchema>;

export type AuthFailureCode = "credentials" | "inactive" | "forbidden" | "setup" | "password" | "username" | "recovery" | "unavailable";
const FAILURE_CODES: readonly AuthFailureCode[] = ["credentials", "inactive", "forbidden", "setup", "password", "username", "recovery"];

export class AuthFailure extends Error {
  readonly code: AuthFailureCode;

  constructor(code: AuthFailureCode, cause?: unknown) {
    super(code, { cause });
    this.name = "AuthFailure";
    this.code = code;
  }
}

function failure(cause: unknown): AuthFailure {
  const host = hostErrorSchema.safeParse(cause);
  const message = host.success ? host.data.message : "";
  const code = FAILURE_CODES.find((candidate) => message.startsWith(`auth.${candidate}:`));
  return new AuthFailure(code ?? "unavailable", cause);
}

async function call<T>(command: string, args: Record<string, unknown>, schema: z.ZodType<T>): Promise<T> {
  if (!isTauri()) throw new AuthFailure("unavailable");
  try {
    return schema.parse(await invokeCommand<unknown>(command, args));
  } catch (cause) {
    if (cause instanceof AuthFailure) throw cause;
    throw failure(cause);
  }
}

export function authStatus(): Promise<AuthStatus> {
  return call("auth_status", {}, authStatusSchema);
}

/** Creates the first owner. The recovery key is shown once and is not stored readably anywhere. */
export function authSetupOwner(displayName: string, username: string, password: string): Promise<WithRecoveryKey> {
  return call("auth_setup_owner", { displayName, username, password }, recoveredSchema);
}

/** `remember` keeps this Windows user signed in on this PC until sign-out or a password change. */
export function authLogin(username: string, password: string, remember = false): Promise<SignedInUser> {
  return call("auth_login", { username, password, remember }, signedInUserSchema);
}

/** Forgotten owner password. Returns the owner, signed in, and a new recovery key. */
export function authRecover(username: string, recoveryKey: string, next: string): Promise<WithRecoveryKey> {
  return call("auth_recover", { username, recoveryKey, next }, recoveredSchema);
}

export function authChangePassword(current: string, next: string): Promise<void> {
  return call("auth_change_password", { current, next }, z.null().or(z.undefined()).transform(() => undefined));
}

export function authNewRecoveryKey(password: string): Promise<string> {
  return call("auth_new_recovery_key", { password }, z.string().min(1));
}

export function authAccount(): Promise<{ recoveryKeySet: boolean }> {
  return call("auth_account", {}, z.object({ recoveryKeySet: z.boolean() }));
}

export function authResetPassword(userId: string, next: string): Promise<ListedUser> {
  return call("auth_reset_password", { userId, next }, listedUserSchema);
}

export function authLogout(): Promise<void> {
  return call("auth_logout", {}, z.null().or(z.undefined()).transform(() => undefined));
}

export function authSession(): Promise<SignedInUser | null> {
  return call("auth_session", {}, signedInUserSchema.nullable());
}

export function authCreateUser(displayName: string, username: string, password: string): Promise<ListedUser> {
  return call("auth_create_user", { displayName, username, password }, listedUserSchema);
}

export function authSetActive(userId: string, active: boolean): Promise<ListedUser> {
  return call("auth_set_active", { userId, active }, listedUserSchema);
}

export function authListUsers(): Promise<ListedUser[]> {
  return call("auth_list_users", {}, z.array(listedUserSchema));
}
