import { z } from "zod";
import { column, selectOptional, selectRows, type SqlExecutor } from "@/core/database";
import { AppError } from "@/core/errors";
import { PRODUCT_UNITS, isGstRateBp, type GstRateBp } from "../domain/catalog";
import type {
  NormalizedProduct,
  Product,
  ProductAlias,
  ProductListItem,
  ProductNameMatch,
  ProductPrice,
} from "../domain/model";
import { likeContains, normalizeLabel } from "../domain/normalize";

const productRow = z.object({
  id: column.text(),
  canonical_name: column.text(),
  description: column.text().nullable(),
  technical_notes: column.text().nullable(),
  hsn_sac: column.text().nullable(),
  default_gst_rate_bp: column.basisPoints().nullable(),
  unit: z.enum(PRODUCT_UNITS).nullable(),
  current_price_paise: column.paise().nonnegative().nullable(),
  is_active: column.boolean(),
  created_at: column.timestamp(),
  updated_at: column.timestamp(),
});

const aliasRow = z.object({
  alias: column.text(),
});

const matchRow = z.object({
  id: column.text(),
  name: column.text(),
});

const idRow = z.object({
  id: column.text(),
});

const listRow = z.object({
  id: column.text(),
  canonical_name: column.text(),
  hsn_sac: column.text().nullable(),
  default_gst_rate_bp: column.basisPoints().nullable(),
  current_price_paise: column.paise().nonnegative().nullable(),
  is_active: column.boolean(),
});

const priceRow = z.object({
  id: column.text(),
  price_paise: column.paise().nonnegative(),
  effective_at: column.timestamp(),
  reason: column.text().nullable(),
});

export interface StoredAlias {
  id: string;
  alias: ProductAlias;
}

export interface StoredPrice {
  id: string;
  pricePaise: number;
  effectiveAt: string;
  reason: string | null;
}

export interface ProductRepository {
  load(id: string): Promise<Product | null>;
  insert(id: string, product: NormalizedProduct): Promise<void>;
  update(id: string, product: NormalizedProduct): Promise<void>;
  replaceAliases(productId: string, aliases: readonly StoredAlias[]): Promise<void>;
  setActive(id: string, active: boolean): Promise<void>;
  findByName(normalizedName: string, exceptId: string | null): Promise<ProductNameMatch | null>;
  insertAlias(productId: string, alias: StoredAlias): Promise<void>;
  deleteAlias(productId: string, normalized: string): Promise<void>;
  /** Append-only. The service calls this in the same transaction as the current-price update. */
  insertPrice(productId: string, price: StoredPrice): Promise<void>;
  prices(productId: string): Promise<ProductPrice[]>;
  /** Deterministic local search. A later search module can replace this method only. */
  search(query: string): Promise<ProductListItem[]>;
  /** Exact canonical name or alias. Several products may share an alias; they are not merged. */
  findByAliasOrName(normalized: string): Promise<string[]>;
  similarNames(normalizedName: string, exceptId: string | null): Promise<ProductNameMatch[]>;
}

function badRow(detail: string): AppError {
  return new AppError("DB_ROW_INVALID", "errors.databaseFailure", { detail });
}

function gstRate(value: number | null): GstRateBp | null {
  if (value === null) return null;
  if (!isGstRateBp(value)) throw badRow(`products.default_gst_rate_bp: ${String(value)} is not a supported rate.`);
  return value;
}

const PRODUCT_COLUMNS = `id, canonical_name, description, technical_notes, hsn_sac, default_gst_rate_bp, unit,
  current_price_paise, is_active, created_at, updated_at`;

const SEARCH_LIMIT = 200;

const LIST_SQL = `SELECT id, canonical_name, hsn_sac, default_gst_rate_bp, current_price_paise, is_active FROM products`;

export function createProductRepository(db: SqlExecutor): ProductRepository {
  const toProduct = async (row: z.output<typeof productRow>): Promise<Product> => {
    const aliases = await selectRows(
      db,
      aliasRow,
      "SELECT alias FROM product_aliases WHERE product_id = ? ORDER BY alias_normalized, id",
      [row.id],
    );
    return {
      id: row.id,
      name: row.canonical_name,
      description: row.description,
      hsnSac: row.hsn_sac,
      gstRateBp: gstRate(row.default_gst_rate_bp),
      unit: row.unit,
      currentPricePaise: row.current_price_paise,
      aliases: aliases.map((item) => item.alias),
      technicalNotes: row.technical_notes,
      isActive: row.is_active,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  };

  return {
    async load(id) {
      const row = await selectOptional(db, productRow, `SELECT ${PRODUCT_COLUMNS} FROM products WHERE id = ?`, [id]);
      return row ? toProduct(row) : null;
    },

    async insert(id, product) {
      await db.execute(
        `INSERT INTO products (
           id, canonical_name, name_normalized, description, technical_notes, hsn_sac,
           default_gst_rate_bp, unit, current_price_paise
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          product.name,
          product.nameNormalized,
          product.description,
          product.technicalNotes,
          product.hsnSac,
          product.gstRateBp,
          product.unit,
          product.pricePaise,
        ],
      );
    },

    async update(id, product) {
      await db.execute(
        `UPDATE products SET
           canonical_name = ?, name_normalized = ?, description = ?, technical_notes = ?, hsn_sac = ?,
           default_gst_rate_bp = ?, unit = ?, current_price_paise = ?,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ?`,
        [
          product.name,
          product.nameNormalized,
          product.description,
          product.technicalNotes,
          product.hsnSac,
          product.gstRateBp,
          product.unit,
          product.pricePaise,
          id,
        ],
      );
    },

    async replaceAliases(productId, aliases) {
      await db.execute("DELETE FROM product_aliases WHERE product_id = ?", [productId]);
      for (const alias of aliases) {
        await db.execute(
          `INSERT INTO product_aliases (id, product_id, alias, alias_normalized) VALUES (?, ?, ?, ?)`,
          [alias.id, productId, alias.alias.text, alias.alias.normalized],
        );
      }
    },

    async setActive(id, active) {
      await db.execute(
        `UPDATE products SET is_active = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`,
        [active ? 1 : 0, id],
      );
    },

    findByName(normalizedName, exceptId) {
      return selectOptional(
        db,
        matchRow,
        "SELECT id, canonical_name AS name FROM products WHERE name_normalized = ?1 AND (?2 IS NULL OR id != ?2)",
        [normalizedName, exceptId],
      );
    },

    async insertAlias(productId, alias) {
      await db.execute(
        `INSERT INTO product_aliases (id, product_id, alias, alias_normalized) VALUES (?, ?, ?, ?)`,
        [alias.id, productId, alias.alias.text, alias.alias.normalized],
      );
      await db.execute(`UPDATE products SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`, [productId]);
    },

    async deleteAlias(productId, normalized) {
      await db.execute("DELETE FROM product_aliases WHERE product_id = ? AND alias_normalized = ?", [productId, normalized]);
      await db.execute(`UPDATE products SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`, [productId]);
    },

    async insertPrice(productId, price) {
      await db.execute(
        `INSERT INTO product_prices (id, product_id, price_paise, effective_at, reason) VALUES (?, ?, ?, ?, ?)`,
        [price.id, productId, price.pricePaise, price.effectiveAt, price.reason],
      );
    },

    async prices(productId) {
      const rows = await selectRows(
        db,
        priceRow,
        `SELECT id, price_paise, effective_at, reason FROM product_prices
         WHERE product_id = ? ORDER BY effective_at DESC, id DESC`,
        [productId],
      );
      return rows.map((row) => ({
        id: row.id,
        pricePaise: row.price_paise,
        effectiveAt: row.effective_at,
        reason: row.reason,
      }));
    },

    async search(query) {
      const trimmed = query.trim();
      if (trimmed === "") {
        const rows = await selectRows(
          db,
          listRow,
          `${LIST_SQL} ORDER BY canonical_name COLLATE NOCASE, id LIMIT ${SEARCH_LIMIT}`,
        );
        return rows.map(toListItem);
      }
      const pattern = likeContains(normalizeLabel(trimmed));
      const rows = await selectRows(
        db,
        listRow,
        `SELECT DISTINCT p.id, p.canonical_name, p.hsn_sac, p.default_gst_rate_bp, p.current_price_paise, p.is_active
         FROM products p
         LEFT JOIN product_aliases a ON a.product_id = p.id
         WHERE p.name_normalized LIKE ?1 ESCAPE '~'
            OR a.alias_normalized LIKE ?1 ESCAPE '~'
            OR ifnull(p.hsn_sac, '') LIKE ?1 ESCAPE '~'
            OR lower(ifnull(p.description, '')) LIKE ?1 ESCAPE '~'
         ORDER BY p.canonical_name COLLATE NOCASE, p.id
         LIMIT ${SEARCH_LIMIT}`,
        [pattern],
      );
      return rows.map(toListItem);
    },

    async findByAliasOrName(normalized) {
      const rows = await selectRows(
        db,
        idRow,
        `SELECT DISTINCT p.id FROM products p
         LEFT JOIN product_aliases a ON a.product_id = p.id
         WHERE p.name_normalized = ?1 OR a.alias_normalized = ?1
         ORDER BY p.canonical_name COLLATE NOCASE, p.id
         LIMIT 20`,
        [normalized],
      );
      return rows.map((row) => row.id);
    },

    async similarNames(normalizedName, exceptId) {
      if (normalizedName.length < 4) return [];
      return selectRows(
        db,
        matchRow,
        `SELECT id, canonical_name AS name FROM products
         WHERE (?2 IS NULL OR id != ?2)
           AND (
             name_normalized = ?1
             OR instr(name_normalized, ?1) > 0
             OR (length(name_normalized) >= 4 AND instr(?1, name_normalized) > 0)
           )
         ORDER BY canonical_name COLLATE NOCASE, id
         LIMIT 5`,
        [normalizedName, exceptId],
      );
    },
  };
}

function toListItem(row: z.output<typeof listRow>): ProductListItem {
  return {
    id: row.id,
    name: row.canonical_name,
    hsnSac: row.hsn_sac,
    gstRateBp: gstRate(row.default_gst_rate_bp),
    currentPricePaise: row.current_price_paise,
    isActive: row.is_active,
  };
}
