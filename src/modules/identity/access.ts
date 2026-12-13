import { AppError } from "@/core/errors";

export type Role = "OWNER" | "STAFF";

/** The signed-in person. The page receives this from Rust; it does not invent it. */
export interface Actor {
  id: string;
  displayName: string;
  role: Role;
  active: boolean;
}

export type Permission =
  | "company.write"
  | "design.write"
  | "customer.write"
  | "product.write"
  | "document.draft"
  | "document.finalize"
  | "document.cancel"
  | "document.trash"
  | "document.numbering"
  | "historical.review"
  | "backup"
  | "settings.ai"
  | "storage.move"
  | "users.manage"
  | "inventory.view"
  | "inventory.operate"
  | "inventory.master"
  | "inventory.approve";

const STAFF_PERMISSIONS = new Set<Permission>([
  "document.draft",
  "historical.review",
  "inventory.view",
  "inventory.operate",
]);

export function allows(role: Role, permission: Permission): boolean {
  return role === "OWNER" || STAFF_PERMISSIONS.has(permission);
}

export interface Access {
  /** `null` means this call site is not enforcing a session (existing tests). A session always returns the actor or throws. */
  allow(permission: Permission): Promise<Actor | null>;
}

export function openAccess(): Access {
  return { allow: () => Promise.resolve(null) };
}

export function sessionAccess(source: () => Promise<Actor | null>): Access {
  return {
    async allow(permission) {
      const actor = await source();
      if (!actor?.active || !allows(actor.role, permission)) {
        throw new AppError("NOT_AUTHORIZED", "errors.notAuthorized");
      }
      return actor;
    },
  };
}

export function fixedAccess(actor: Actor | null): Access {
  return sessionAccess(() => Promise.resolve(actor));
}
