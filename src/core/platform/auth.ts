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

export type AuthFailureCode = "credentials" | "inactive" | "forbidden" | "setup" | "password" | "username" | "unavailable";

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
  const match = /^auth\.(credentials|inactive|forbidden|setup|password|username):/.exec(message);
  const code = match?.[1];
  if (code === "credentials" || code === "inactive" || code === "forbidden" || code === "setup" || code === "password" || code === "username") {
    return new AuthFailure(code, cause);
  }
  return new AuthFailure("unavailable", cause);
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

export function authSetupOwner(displayName: string, username: string, password: string): Promise<SignedInUser> {
  return call("auth_setup_owner", { displayName, username, password }, signedInUserSchema);
}

export function authLogin(username: string, password: string): Promise<SignedInUser> {
  return call("auth_login", { username, password }, signedInUserSchema);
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
