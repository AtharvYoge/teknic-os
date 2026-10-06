import type { SqlDatabase, SqlExecutor } from "@/core/database";
import { AppError } from "@/core/errors";
import { createUlid } from "@/core/ids";
import { recordAudit, type NewAuditRecord } from "@/modules/audit";
import { openAccess, type Access, type Actor } from "@/modules/identity/access";
import {
  createProductRepository,
  type ProductRepository,
  type StoredAlias,
  type StoredPrice,
} from "../data/product-repository";
import { ProductDuplicateError } from "../domain/errors";
import {
  productAuditValue,
  toProductSnapshot,
  type NormalizedProduct,
  type Product,
  type ProductInput,
  type ProductListItem,
  type ProductNameMatch,
  type ProductPrice,
  type ProductSnapshot,
} from "../domain/model";
import { normalizeLabel } from "../domain/normalize";
import { parseAlias, parseProductInput, ProductValidationError } from "../domain/validation";

/**
 * Authoritative product catalog. Callers, including a future copilot, use these methods.
 * They do not write SQL and they do not choose a price that this service did not approve.
 */
export interface ProductService {
  findProduct(id: string): Promise<Product>;
  /** Exact canonical name or alias. More than one product may match; they are not merged. */
  findProductByAlias(alias: string): Promise<Product[]>;
  resolveCurrentApprovedPrice(id: string): Promise<number | null>;
  getProductSnapshot(id: string): Promise<ProductSnapshot>;
  /** Canonical name, aliases, HSN/SAC and description. Inactive products stay in the results. */
  listProductCandidates(query: string): Promise<ProductListItem[]>;
  /** Non-blocking hint. A similar name is not a duplicate and does not stop create. */
  similarNames(name: string, exceptId?: string): Promise<ProductNameMatch[]>;
  create(input: ProductInput): Promise<Product>;
  update(id: string, input: ProductInput): Promise<Product>;
  deactivate(id: string): Promise<Product>;
  reactivate(id: string): Promise<Product>;
  addAlias(id: string, alias: string): Promise<Product>;
  removeAlias(id: string, alias: string): Promise<Product>;
  priceHistory(id: string): Promise<ProductPrice[]>;
}

export interface ProductClock {
  ulid: () => string;
  now: () => string;
}

const defaultClock = (): ProductClock => ({
  ulid: () => createUlid(),
  now: () => new Date().toISOString(),
});

function notFound(id: string): AppError {
  return new AppError("PRODUCT_NOT_FOUND", "errors.productNotFound", { detail: id });
}

function aliasRecord(
  clock: ProductClock,
  action: "product.alias_added" | "product.alias_removed",
  productId: string,
  alias: string,
  actor: Actor | null,
): NewAuditRecord {
  const added = action === "product.alias_added";
  return {
    id: clock.ulid(),
    userId: actor?.id ?? null,
    actorName: actor?.displayName ?? null,
    action,
    entityType: "product",
    entityId: productId,
    summary: added ? "Added product alias" : "Removed product alias",
    oldValue: added ? null : JSON.stringify({ alias }),
    newValue: added ? JSON.stringify({ alias }) : null,
  };
}

export function createProductService(
  db: SqlDatabase,
  repositoryFor: (executor: SqlExecutor) => ProductRepository = createProductRepository,
  audit: (tx: SqlExecutor, record: NewAuditRecord) => Promise<void> = recordAudit,
  clock: ProductClock = defaultClock(),
  access: Access = openAccess(),
): ProductService {
  const requireProduct = async (repository: ProductRepository, id: string): Promise<Product> => {
    const product = await repository.load(id);
    if (!product) throw notFound(id);
    return product;
  };

  const write = async (tx: SqlExecutor, id: string | null, normalized: NormalizedProduct, actor: Actor | null): Promise<Product> => {
    const repository = repositoryFor(tx);
    const existing = id ? await requireProduct(repository, id) : null;
    const taken = await repository.findByName(normalized.nameNormalized, existing?.id ?? null);
    if (taken) throw new ProductDuplicateError(taken.id, taken.name);

    const productId = existing?.id ?? clock.ulid();
    if (existing) await repository.update(productId, normalized);
    else await repository.insert(productId, normalized);
    const aliases: StoredAlias[] = normalized.aliases.map((alias) => ({ id: clock.ulid(), alias }));
    await repository.replaceAliases(productId, aliases);

    const previousPrice = existing?.currentPricePaise ?? null;
    const priceChanged = previousPrice !== normalized.pricePaise;
    if (priceChanged && normalized.pricePaise !== null) {
      const price: StoredPrice = {
        id: clock.ulid(),
        pricePaise: normalized.pricePaise,
        effectiveAt: clock.now(),
        reason: normalized.priceReason,
      };
      await repository.insertPrice(productId, price);
    }

    const saved = await repository.load(productId);
    if (!saved) {
      throw new AppError("DB_FAILURE", "errors.databaseFailure", {
        detail: "Product was not readable after it was saved.",
      });
    }
    await audit(tx, {
      id: clock.ulid(),
      userId: actor?.id ?? null,
      actorName: actor?.displayName ?? null,
      action: existing ? "product.updated" : "product.created",
      entityType: "product",
      entityId: productId,
      summary: existing ? "Updated product" : "Created product",
      oldValue: existing ? JSON.stringify(productAuditValue(existing)) : null,
      newValue: JSON.stringify(productAuditValue(saved)),
    });

    const previous = new Map((existing?.aliases ?? []).map((alias) => [normalizeLabel(alias), alias]));
    const next = new Map(saved.aliases.map((alias) => [normalizeLabel(alias), alias]));
    for (const [key, alias] of previous) {
      if (!next.has(key)) await audit(tx, aliasRecord(clock, "product.alias_removed", productId, alias, actor));
    }
    for (const [key, alias] of next) {
      if (!previous.has(key)) await audit(tx, aliasRecord(clock, "product.alias_added", productId, alias, actor));
    }

    if (existing && priceChanged) {
      await audit(tx, {
        id: clock.ulid(),
        userId: actor?.id ?? null,
        actorName: actor?.displayName ?? null,
        action: "product.price_changed",
        entityType: "product",
        entityId: productId,
        summary: "Changed approved price",
        oldValue: JSON.stringify({ pricePaise: previousPrice }),
        newValue: JSON.stringify({ pricePaise: normalized.pricePaise, reason: normalized.priceReason }),
      });
    }
    return saved;
  };

  return {
    findProduct(id) {
      return db.transaction((tx) => requireProduct(repositoryFor(tx), id), { label: "product.get" });
    },

    findProductByAlias(alias) {
      const normalized = normalizeLabel(alias);
      if (normalized === "") return Promise.resolve([]);
      return db.transaction(
        async (tx) => {
          const repository = repositoryFor(tx);
          const ids = await repository.findByAliasOrName(normalized);
          const products: Product[] = [];
          for (const id of ids) {
            const product = await repository.load(id);
            if (product) products.push(product);
          }
          return products;
        },
        { label: "product.alias_lookup" },
      );
    },

    async resolveCurrentApprovedPrice(id) {
      const product = await db.transaction((tx) => requireProduct(repositoryFor(tx), id), { label: "product.price" });
      return product.currentPricePaise;
    },

    async getProductSnapshot(id) {
      const product = await db.transaction((tx) => requireProduct(repositoryFor(tx), id), { label: "product.snapshot" });
      return toProductSnapshot(product, clock.now());
    },

    listProductCandidates(query) {
      return db.transaction((tx) => repositoryFor(tx).search(query), { label: "product.search" });
    },

    similarNames(name, exceptId) {
      const normalized = normalizeLabel(name);
      return db.transaction((tx) => repositoryFor(tx).similarNames(normalized, exceptId ?? null), {
        label: "product.similar",
      });
    },

    async create(input) {
      const actor = await access.allow("product.write");
      const normalized = parseProductInput(input);
      return db.transaction((tx) => write(tx, null, normalized, actor), { label: "product.create" });
    },

    async update(id, input) {
      const actor = await access.allow("product.write");
      const normalized = parseProductInput(input);
      return db.transaction((tx) => write(tx, id, normalized, actor), { label: "product.update" });
    },

    async deactivate(id) {
      return setActive(db, repositoryFor, audit, clock, id, false, await access.allow("product.write"));
    },

    async reactivate(id) {
      return setActive(db, repositoryFor, audit, clock, id, true, await access.allow("product.write"));
    },

    async addAlias(id, alias) {
      const actor = await access.allow("product.write");
      return db.transaction(
        async (tx) => {
          const repository = repositoryFor(tx);
          const existing = await requireProduct(repository, id);
          const parsed = parseAlias(existing.name, alias);
          if (existing.aliases.some((item) => normalizeLabel(item) === parsed.normalized)) {
            throw new ProductValidationError([{ path: "aliases", code: "duplicateAlias" }]);
          }
          const stored: StoredAlias = { id: clock.ulid(), alias: parsed };
          await repository.insertAlias(id, stored);
          await audit(tx, aliasRecord(clock, "product.alias_added", id, parsed.text, actor));
          return requireProduct(repository, id);
        },
        { label: "product.alias_add" },
      );
    },

    async removeAlias(id, alias) {
      const actor = await access.allow("product.write");
      const normalized = normalizeLabel(alias);
      if (normalized === "") throw new ProductValidationError([{ path: "aliases", code: "required" }]);
      return db.transaction(
        async (tx) => {
          const repository = repositoryFor(tx);
          const existing = await requireProduct(repository, id);
          const match = existing.aliases.find((item) => normalizeLabel(item) === normalized);
          if (!match) throw new ProductValidationError([{ path: "aliases", code: "unknownAlias" }]);
          await repository.deleteAlias(id, normalized);
          await audit(tx, aliasRecord(clock, "product.alias_removed", id, match, actor));
          return requireProduct(repository, id);
        },
        { label: "product.alias_remove" },
      );
    },

    priceHistory(id) {
      return db.transaction(
        async (tx) => {
          const repository = repositoryFor(tx);
          await requireProduct(repository, id);
          return repository.prices(id);
        },
        { label: "product.price_history" },
      );
    },
  };
}

function setActive(
  db: SqlDatabase,
  repositoryFor: (executor: SqlExecutor) => ProductRepository,
  audit: (tx: SqlExecutor, record: NewAuditRecord) => Promise<void>,
  clock: ProductClock,
  id: string,
  active: boolean,
  actor: Actor | null,
): Promise<Product> {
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
        action: active ? "product.reactivated" : "product.deactivated",
        entityType: "product",
        entityId: id,
        summary: active ? "Reactivated product" : "Deactivated product",
        oldValue: JSON.stringify(productAuditValue(existing)),
        newValue: JSON.stringify(productAuditValue(saved)),
      });
      return saved;
    },
    { label: active ? "product.reactivate" : "product.deactivate" },
  );
}
