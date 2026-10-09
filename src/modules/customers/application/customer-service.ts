import type { SqlDatabase, SqlExecutor } from "@/core/database";
import { AppError } from "@/core/errors";
import { createUlid } from "@/core/ids";
import { recordAudit, type NewAuditRecord } from "@/modules/audit";
import { openAccess, type Access, type Actor } from "@/modules/identity/access";
import {
  createCustomerRepository,
  type CustomerDetails,
  type CustomerRepository,
  type StoredAlias,
} from "../data/customer-repository";
import { CustomerDuplicateError, CustomerInUseError } from "../domain/errors";
import {
  customerAuditValue,
  toCustomerSnapshot,
  type Customer,
  type CustomerDependencies,
  type CustomerInput,
  type CustomerListItem,
  type CustomerNameMatch,
  type CustomerSnapshot,
  type NormalizedCustomer,
  type TrashedCustomer,
} from "../domain/model";
import { normalizeLabel } from "../domain/normalize";
import { parseAlias, parseCustomerInput, CustomerValidationError } from "../domain/validation";

export interface CustomerService {
  get(id: string): Promise<Customer>;
  /** Canonical name, aliases, GSTIN, PAN and contact person. Inactive customers stay in the results. */
  search(query: string): Promise<CustomerListItem[]>;
  /** Non-blocking hint. A similar name is not a duplicate and does not stop create. */
  similarNames(name: string, exceptId?: string): Promise<CustomerNameMatch[]>;
  create(input: CustomerInput): Promise<Customer>;
  update(id: string, input: CustomerInput): Promise<Customer>;
  deactivate(id: string): Promise<Customer>;
  reactivate(id: string): Promise<Customer>;
  addAlias(id: string, alias: string): Promise<Customer>;
  removeAlias(id: string, alias: string): Promise<Customer>;
  /** Detached copy for a future document. Does not write a document version. */
  snapshot(id: string): Promise<CustomerSnapshot>;
  /** Documents and linked evidence that still refer to the customer. */
  dependencies(id: string): Promise<CustomerDependencies>;
  /** Hides the customer from lists and pickers. Its documents and evidence are not touched. Owner only. */
  moveToTrash(id: string): Promise<Customer>;
  restoreFromTrash(id: string): Promise<Customer>;
  /**
   * Removes the customer for good, with its own addresses, contact and aliases. Refused with
   * `CustomerInUseError` while a document or linked evidence refers to it. Audit history stays. Owner only.
   */
  deletePermanently(id: string): Promise<void>;
  trash(): Promise<TrashedCustomer[]>;
}

export interface CustomerClock {
  ulid: () => string;
  now: () => string;
}

const defaultClock = (): CustomerClock => ({
  ulid: () => createUlid(),
  now: () => new Date().toISOString(),
});

function detailsOf(customer: NormalizedCustomer, ulid: () => string): CustomerDetails {
  return {
    billingAddress: customer.billingAddress ? { id: ulid(), address: customer.billingAddress } : null,
    shippingAddress: customer.shippingAddress ? { id: ulid(), address: customer.shippingAddress } : null,
    contact: customer.contact ? { id: ulid(), ...customer.contact } : null,
    aliases: customer.aliases.map((alias) => ({ id: ulid(), alias })),
  };
}

function notFound(id: string): AppError {
  return new AppError("CUSTOMER_NOT_FOUND", "errors.customerNotFound", { detail: id });
}

function aliasRecord(
  clock: CustomerClock,
  action: "customer.alias_added" | "customer.alias_removed",
  customerId: string,
  alias: string,
  actor: Actor | null,
): NewAuditRecord {
  const added = action === "customer.alias_added";
  return {
    id: clock.ulid(),
    userId: actor?.id ?? null,
    actorName: actor?.displayName ?? null,
    action,
    entityType: "customer",
    entityId: customerId,
    summary: added ? "Added customer alias" : "Removed customer alias",
    oldValue: added ? null : JSON.stringify({ alias }),
    newValue: added ? JSON.stringify({ alias }) : null,
  };
}

export function createCustomerService(
  db: SqlDatabase,
  repositoryFor: (executor: SqlExecutor) => CustomerRepository = createCustomerRepository,
  audit: (tx: SqlExecutor, record: NewAuditRecord) => Promise<void> = recordAudit,
  clock: CustomerClock = defaultClock(),
  access: Access = openAccess(),
): CustomerService {
  const requireCustomer = async (repository: CustomerRepository, id: string): Promise<Customer> => {
    const customer = await repository.load(id);
    if (!customer) throw notFound(id);
    return customer;
  };

  const assertAvailable = async (repository: CustomerRepository, customer: NormalizedCustomer, exceptId: string | null) => {
    if (customer.gstin) {
      const existing = await repository.findByGstin(customer.gstin, exceptId);
      if (existing) throw new CustomerDuplicateError("gstin", existing.id, existing.name);
    }
    if (customer.pan) {
      const existing = await repository.findByPan(customer.pan, exceptId);
      if (existing) throw new CustomerDuplicateError("pan", existing.id, existing.name);
    }
  };

  const write = async (tx: SqlExecutor, id: string | null, normalized: NormalizedCustomer, actor: Actor | null): Promise<Customer> => {
    const repository = repositoryFor(tx);
    const existing = id ? await requireCustomer(repository, id) : null;
    await assertAvailable(repository, normalized, existing?.id ?? null);
    const customerId = existing?.id ?? clock.ulid();
    if (existing) await repository.update(customerId, normalized);
    else await repository.insert(customerId, normalized);
    await repository.replaceDetails(customerId, detailsOf(normalized, clock.ulid));

    const saved = await repository.load(customerId);
    if (!saved) {
      throw new AppError("DB_FAILURE", "errors.databaseFailure", {
        detail: "Customer was not readable after it was saved.",
      });
    }
    await audit(tx, {
      id: clock.ulid(),
      userId: actor?.id ?? null,
      actorName: actor?.displayName ?? null,
      action: existing ? "customer.updated" : "customer.created",
      entityType: "customer",
      entityId: customerId,
      summary: existing ? "Updated customer" : "Created customer",
      oldValue: existing ? JSON.stringify(customerAuditValue(existing)) : null,
      newValue: JSON.stringify(customerAuditValue(saved)),
    });

    const previous = new Map((existing?.aliases ?? []).map((alias) => [normalizeLabel(alias), alias]));
    const next = new Map(saved.aliases.map((alias) => [normalizeLabel(alias), alias]));
    for (const [key, alias] of previous) {
      if (!next.has(key)) await audit(tx, aliasRecord(clock, "customer.alias_removed", customerId, alias, actor));
    }
    for (const [key, alias] of next) {
      if (!previous.has(key)) await audit(tx, aliasRecord(clock, "customer.alias_added", customerId, alias, actor));
    }
    return saved;
  };

  return {
    get(id) {
      return db.transaction((tx) => requireCustomer(repositoryFor(tx), id), { label: "customer.get" });
    },

    search(query) {
      return db.transaction((tx) => repositoryFor(tx).search(query), { label: "customer.search" });
    },

    similarNames(name, exceptId) {
      const normalized = normalizeLabel(name);
      return db.transaction((tx) => repositoryFor(tx).similarNames(normalized, exceptId ?? null), {
        label: "customer.similar",
      });
    },

    async create(input) {
      const actor = await access.allow("customer.write");
      const normalized = parseCustomerInput(input);
      return db.transaction((tx) => write(tx, null, normalized, actor), { label: "customer.create" });
    },

    async update(id, input) {
      const actor = await access.allow("customer.write");
      const normalized = parseCustomerInput(input);
      return db.transaction((tx) => write(tx, id, normalized, actor), { label: "customer.update" });
    },

    async deactivate(id) {
      return setActive(db, repositoryFor, audit, clock, id, false, await access.allow("customer.write"));
    },

    async reactivate(id) {
      return setActive(db, repositoryFor, audit, clock, id, true, await access.allow("customer.write"));
    },

    async addAlias(id, alias) {
      const actor = await access.allow("customer.write");
      return db.transaction(
        async (tx) => {
          const repository = repositoryFor(tx);
          const existing = await requireCustomer(repository, id);
          const parsed = parseAlias(existing.name, alias);
          if (existing.aliases.some((item) => normalizeLabel(item) === parsed.normalized)) {
            throw new CustomerValidationError([{ path: "aliases", code: "duplicateAlias" }]);
          }
          const stored: StoredAlias = { id: clock.ulid(), alias: parsed };
          await repository.insertAlias(id, stored);
          await audit(tx, aliasRecord(clock, "customer.alias_added", id, parsed.text, actor));
          return requireCustomer(repository, id);
        },
        { label: "customer.alias_add" },
      );
    },

    async removeAlias(id, alias) {
      const actor = await access.allow("customer.write");
      const normalized = normalizeLabel(alias);
      if (normalized === "") throw new CustomerValidationError([{ path: "aliases", code: "required" }]);
      return db.transaction(
        async (tx) => {
          const repository = repositoryFor(tx);
          const existing = await requireCustomer(repository, id);
          const match = existing.aliases.find((item) => normalizeLabel(item) === normalized);
          if (!match) throw new CustomerValidationError([{ path: "aliases", code: "unknownAlias" }]);
          await repository.deleteAlias(id, normalized);
          await audit(tx, aliasRecord(clock, "customer.alias_removed", id, match, actor));
          return requireCustomer(repository, id);
        },
        { label: "customer.alias_remove" },
      );
    },

    async snapshot(id) {
      const customer = await db.transaction((tx) => requireCustomer(repositoryFor(tx), id), { label: "customer.snapshot" });
      return toCustomerSnapshot(customer, clock.now());
    },

    dependencies(id) {
      return db.transaction(
        async (tx) => {
          const repository = repositoryFor(tx);
          await requireCustomer(repository, id);
          return repository.dependencies(id);
        },
        { label: "customer.dependencies" },
      );
    },

    async moveToTrash(id) {
      const actor = await access.allow("customer.write");
      return db.transaction(
        async (tx) => {
          const repository = repositoryFor(tx);
          const existing = await requireCustomer(repository, id);
          if (existing.trashedAt !== null) return existing;
          await repository.trash(id, clock.now(), actor?.id ?? null);
          await audit(tx, trashRecord(clock, "customer.trashed", existing, actor));
          return requireCustomer(repository, id);
        },
        { label: "customer.trash" },
      );
    },

    async restoreFromTrash(id) {
      const actor = await access.allow("customer.write");
      return db.transaction(
        async (tx) => {
          const repository = repositoryFor(tx);
          const existing = await requireCustomer(repository, id);
          if (existing.trashedAt === null) return existing;
          await repository.restore(id);
          await audit(tx, trashRecord(clock, "customer.restored", existing, actor));
          return requireCustomer(repository, id);
        },
        { label: "customer.restore" },
      );
    },

    async deletePermanently(id) {
      const actor = await access.allow("customer.write");
      await db.transaction(
        async (tx) => {
          const repository = repositoryFor(tx);
          const existing = await requireCustomer(repository, id);
          const dependencies = await repository.dependencies(id);
          if (dependencies.documents > 0 || dependencies.evidence > 0) {
            throw new CustomerInUseError(id, existing.name, dependencies);
          }
          await repository.delete(id);
          await audit(tx, {
            id: clock.ulid(),
            userId: actor?.id ?? null,
            actorName: actor?.displayName ?? null,
            action: "customer.deleted",
            entityType: "customer",
            entityId: id,
            summary: "Deleted customer permanently",
            oldValue: JSON.stringify(customerAuditValue(existing)),
            newValue: null,
          });
        },
        { label: "customer.delete" },
      );
    },

    trash() {
      return db.transaction(
        async (tx) => {
          const repository = repositoryFor(tx);
          const rows = await repository.listTrash();
          const result: TrashedCustomer[] = [];
          for (const row of rows) result.push({ ...row, dependencies: await repository.dependencies(row.id) });
          return result;
        },
        { label: "customer.trash_list" },
      );
    },
  };
}

function trashRecord(
  clock: CustomerClock,
  action: "customer.trashed" | "customer.restored",
  customer: Customer,
  actor: Actor | null,
): NewAuditRecord {
  const trashed = action === "customer.trashed";
  return {
    id: clock.ulid(),
    userId: actor?.id ?? null,
    actorName: actor?.displayName ?? null,
    action,
    entityType: "customer",
    entityId: customer.id,
    summary: trashed ? "Moved customer to Trash" : "Restored customer from Trash",
    oldValue: JSON.stringify({ name: customer.name, trashed: !trashed }),
    newValue: JSON.stringify({ name: customer.name, trashed }),
  };
}

function setActive(
  db: SqlDatabase,
  repositoryFor: (executor: SqlExecutor) => CustomerRepository,
  audit: (tx: SqlExecutor, record: NewAuditRecord) => Promise<void>,
  clock: CustomerClock,
  id: string,
  active: boolean,
  actor: Actor | null,
): Promise<Customer> {
  return db.transaction(
    async (tx) => {
      const repository = repositoryFor(tx);
      const existing = await repository.load(id);
      if (!existing) throw notFound(id);
      if (existing.isActive === active) return existing;
      await repository.setActive(id, active);
      const saved = await repository.load(id);
      if (!saved) throw notFound(id);
      await audit(tx, {
        id: clock.ulid(),
        userId: actor?.id ?? null,
        actorName: actor?.displayName ?? null,
        action: active ? "customer.reactivated" : "customer.deactivated",
        entityType: "customer",
        entityId: id,
        summary: active ? "Reactivated customer" : "Deactivated customer",
        oldValue: JSON.stringify(customerAuditValue(existing)),
        newValue: JSON.stringify(customerAuditValue(saved)),
      });
      return saved;
    },
    { label: active ? "customer.reactivate" : "customer.deactivate" },
  );
}
