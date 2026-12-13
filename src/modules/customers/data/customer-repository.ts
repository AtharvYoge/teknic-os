import { z } from "zod";
import { column, selectOptional, selectRows, type SqlExecutor } from "@/core/database";
import { AppError } from "@/core/errors";
import { compactGstin, isGstStateCode, type GstStateCode } from "@/core/india";
import type {
  Customer,
  CustomerAddress,
  CustomerAlias,
  CustomerDependencies,
  CustomerForeign,
  CustomerListItem,
  CustomerNameMatch,
  NormalizedCustomer,
} from "../domain/model";
import { likeContains, normalizeLabel } from "../domain/normalize";

const customerRow = z.object({
  id: column.text(),
  name: column.text(),
  gstin: column.text().nullable(),
  pan: column.text().nullable(),
  udyam_number: column.text().nullable(),
  foreign_tax_label: column.text().nullable(),
  foreign_tax_number: column.text().nullable(),
  export_destination: column.text().nullable(),
  export_currency_note: column.text().nullable(),
  state_code: column.text().nullable(),
  notes: column.text().nullable(),
  shipping_same_as_billing: column.boolean(),
  is_active: column.boolean(),
  trashed_at: column.text().nullable(),
  created_at: column.timestamp(),
  updated_at: column.timestamp(),
});

const countRow = z.object({ n: column.integer() });

const trashRow = z.object({
  id: column.text(),
  name: column.text(),
  gstin: column.text().nullable(),
  trashed_at: column.text(),
});

const addressRow = z.object({
  kind: z.enum(["BILLING", "SHIPPING"]),
  line1: column.text().nullable(),
  line2: column.text().nullable(),
  line3: column.text().nullable(),
  city: column.text().nullable(),
  state: column.text(),
  state_code: column.text().nullable(),
  pincode: column.text().nullable(),
  country: column.text(),
});

const contactRow = z.object({
  contact_name: column.text().nullable(),
  phone: column.text().nullable(),
  email: column.text().nullable(),
});

const aliasRow = z.object({
  alias: column.text(),
});

const idNameRow = z.object({ id: column.text(), name: column.text() });

const matchRow = z.object({
  id: column.text(),
  name: column.text(),
  gstin: column.text().nullable(),
  city: column.text().nullable(),
  is_active: column.boolean(),
  exact_name: column.boolean(),
});

const listRow = z.object({
  id: column.text(),
  name: column.text(),
  gstin: column.text().nullable(),
  state_code: column.text().nullable(),
  is_active: column.boolean(),
  billing_state: column.text().nullable(),
});

export interface StoredAddress {
  id: string;
  address: CustomerAddress;
}

export interface StoredContact {
  id: string;
  contactName: string | null;
  phone: string | null;
  email: string | null;
}

export interface StoredAlias {
  id: string;
  alias: CustomerAlias;
}

/** Child rows, already given ids by the service. Replaced as a set on every save. */
export interface CustomerDetails {
  billingAddress: StoredAddress | null;
  shippingAddress: StoredAddress | null;
  contact: StoredContact | null;
  aliases: readonly StoredAlias[];
}

export interface CustomerRepository {
  load(id: string): Promise<Customer | null>;
  insert(id: string, customer: NormalizedCustomer): Promise<void>;
  update(id: string, customer: NormalizedCustomer): Promise<void>;
  replaceDetails(customerId: string, details: CustomerDetails): Promise<void>;
  setActive(id: string, active: boolean): Promise<void>;
  findByGstin(gstin: string, exceptId: string | null): Promise<{ id: string; name: string } | null>;
  findByPan(pan: string, exceptId: string | null): Promise<{ id: string; name: string } | null>;
  insertAlias(customerId: string, alias: StoredAlias): Promise<void>;
  deleteAlias(customerId: string, normalized: string): Promise<void>;
  /** Deterministic local search. A later search module can replace this method only. */
  search(query: string): Promise<CustomerListItem[]>;
  similarNames(normalizedName: string, exceptId: string | null): Promise<CustomerNameMatch[]>;
  dependencies(id: string): Promise<CustomerDependencies>;
  trash(id: string, at: string, userId: string | null): Promise<void>;
  restore(id: string): Promise<void>;
  /** Removes the customer and its own addresses, contact and aliases. Fails if a document refers to it. */
  delete(id: string): Promise<void>;
  listTrash(): Promise<{ id: string; name: string; gstin: string | null; trashedAt: string }[]>;
}

function badRow(detail: string): AppError {
  return new AppError("DB_ROW_INVALID", "errors.databaseFailure", { detail });
}

function optionalStateCode(value: string | null): GstStateCode | null {
  if (value === null) return null;
  if (!isGstStateCode(value)) throw badRow("customers.state_code: unknown GST state code.");
  return value;
}

function addressStateCode(value: string | null): GstStateCode | null {
  if (value === null) return null;
  if (!isGstStateCode(value)) throw badRow("customer_addresses.state_code: unknown GST state code.");
  return value;
}

function foreignParams(foreign: CustomerForeign | null): (string | null)[] {
  return [foreign?.taxLabel ?? null, foreign?.taxNumber ?? null, foreign?.destination ?? null, foreign?.currencyNote ?? null];
}

const CUSTOMER_COLUMNS = `id, name, gstin, pan, udyam_number, foreign_tax_label, foreign_tax_number,
  export_destination, export_currency_note, state_code, notes, shipping_same_as_billing,
  is_active, (SELECT trashed_at FROM customer_trash t WHERE t.customer_id = customers.id) AS trashed_at,
  created_at, updated_at`;

const NOT_TRASHED = "NOT EXISTS (SELECT 1 FROM customer_trash t WHERE t.customer_id = c.id)";

const SEARCH_LIMIT = 200;

const LIST_SQL = `SELECT c.id, c.name, c.gstin, c.state_code, c.is_active, b.state AS billing_state
  FROM customers c
  LEFT JOIN customer_addresses b ON b.customer_id = c.id AND b.kind = 'BILLING'`;

export function createCustomerRepository(db: SqlExecutor): CustomerRepository {
  return {
    async load(id) {
      const row = await selectOptional(db, customerRow, `SELECT ${CUSTOMER_COLUMNS} FROM customers WHERE id = ?`, [id]);
      if (!row) return null;

      const addresses = await selectRows(
        db,
        addressRow,
        `SELECT kind, line1, line2, line3, city, state, state_code, pincode, country
         FROM customer_addresses WHERE customer_id = ?`,
        [id],
      );
      const contact = await selectOptional(
        db,
        contactRow,
        "SELECT contact_name, phone, email FROM customer_contacts WHERE customer_id = ?",
        [id],
      );
      const aliases = await selectRows(
        db,
        aliasRow,
        "SELECT alias FROM customer_aliases WHERE customer_id = ? ORDER BY alias_normalized, id",
        [id],
      );

      const address = (kind: "BILLING" | "SHIPPING"): CustomerAddress | null => {
        const found = addresses.find((item) => item.kind === kind);
        if (!found) return null;
        return {
          line1: found.line1,
          line2: found.line2,
          line3: found.line3,
          city: found.city,
          state: found.state,
          stateCode: addressStateCode(found.state_code),
          pincode: found.pincode,
          country: found.country,
        };
      };

      return {
        id: row.id,
        name: row.name,
        gstin: row.gstin,
        pan: row.pan,
        udyamNumber: row.udyam_number,
        foreign:
          row.foreign_tax_label === null && row.foreign_tax_number === null && row.export_destination === null && row.export_currency_note === null
            ? null
            : {
                taxLabel: row.foreign_tax_label,
                taxNumber: row.foreign_tax_number,
                destination: row.export_destination,
                currencyNote: row.export_currency_note,
              },
        stateCode: optionalStateCode(row.state_code),
        billingAddress: address("BILLING"),
        shippingSameAsBilling: row.shipping_same_as_billing,
        shippingAddress: row.shipping_same_as_billing ? null : address("SHIPPING"),
        contactName: contact?.contact_name ?? null,
        phone: contact?.phone ?? null,
        email: contact?.email ?? null,
        aliases: aliases.map((item) => item.alias),
        notes: row.notes,
        isActive: row.is_active,
        trashedAt: row.trashed_at,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      };
    },

    async insert(id, customer) {
      await db.execute(
        `INSERT INTO customers (
           id, name, name_normalized, gstin, pan, udyam_number, state_code, notes, shipping_same_as_billing,
           foreign_tax_label, foreign_tax_number, export_destination, export_currency_note
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          customer.name,
          customer.nameNormalized,
          customer.gstin,
          customer.pan,
          customer.udyamNumber,
          customer.stateCode,
          customer.notes,
          customer.shippingSameAsBilling ? 1 : 0,
          ...foreignParams(customer.foreign),
        ],
      );
    },

    async update(id, customer) {
      await db.execute(
        `UPDATE customers
         SET name = ?, name_normalized = ?, gstin = ?, pan = ?, udyam_number = ?, state_code = ?, notes = ?,
             shipping_same_as_billing = ?, foreign_tax_label = ?, foreign_tax_number = ?,
             export_destination = ?, export_currency_note = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ?`,
        [
          customer.name,
          customer.nameNormalized,
          customer.gstin,
          customer.pan,
          customer.udyamNumber,
          customer.stateCode,
          customer.notes,
          customer.shippingSameAsBilling ? 1 : 0,
          ...foreignParams(customer.foreign),
          id,
        ],
      );
    },

    async replaceDetails(customerId, details) {
      await db.execute("DELETE FROM customer_addresses WHERE customer_id = ?", [customerId]);
      await db.execute("DELETE FROM customer_contacts WHERE customer_id = ?", [customerId]);
      await db.execute("DELETE FROM customer_aliases WHERE customer_id = ?", [customerId]);

      const writeAddress = async (kind: "BILLING" | "SHIPPING", stored: StoredAddress | null) => {
        if (!stored) return;
        const address = stored.address;
        await db.execute(
          `INSERT INTO customer_addresses (
             id, customer_id, kind, line1, line2, line3, city, state, state_code, pincode, country
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            stored.id,
            customerId,
            kind,
            address.line1,
            address.line2,
            address.line3,
            address.city,
            address.state,
            address.stateCode,
            address.pincode,
            address.country,
          ],
        );
      };
      await writeAddress("BILLING", details.billingAddress);
      await writeAddress("SHIPPING", details.shippingAddress);

      if (details.contact) {
        await db.execute(
          `INSERT INTO customer_contacts (id, customer_id, contact_name, phone, email) VALUES (?, ?, ?, ?, ?)`,
          [
            details.contact.id,
            customerId,
            details.contact.contactName,
            details.contact.phone,
            details.contact.email,
          ],
        );
      }
      for (const alias of details.aliases) {
        await db.execute(
          `INSERT INTO customer_aliases (id, customer_id, alias, alias_normalized) VALUES (?, ?, ?, ?)`,
          [alias.id, customerId, alias.alias.text, alias.alias.normalized],
        );
      }
    },

    async setActive(id, active) {
      await db.execute(
        `UPDATE customers SET is_active = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`,
        [active ? 1 : 0, id],
      );
    },

    findByGstin(gstin, exceptId) {
      return selectOptional(
        db,
        idNameRow,
        "SELECT id, name FROM customers WHERE gstin = ?1 AND (?2 IS NULL OR id != ?2)",
        [gstin, exceptId],
      );
    },

    findByPan(pan, exceptId) {
      return selectOptional(
        db,
        idNameRow,
        "SELECT id, name FROM customers WHERE pan = ?1 AND (?2 IS NULL OR id != ?2)",
        [pan, exceptId],
      );
    },

    async insertAlias(customerId, alias) {
      await db.execute(
        `INSERT INTO customer_aliases (id, customer_id, alias, alias_normalized) VALUES (?, ?, ?, ?)`,
        [alias.id, customerId, alias.alias.text, alias.alias.normalized],
      );
      await db.execute(`UPDATE customers SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`, [customerId]);
    },

    async deleteAlias(customerId, normalized) {
      await db.execute("DELETE FROM customer_aliases WHERE customer_id = ? AND alias_normalized = ?", [
        customerId,
        normalized,
      ]);
      await db.execute(`UPDATE customers SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`, [customerId]);
    },

    async search(query) {
      const trimmed = query.trim();
      if (trimmed === "") {
        const rows = await selectRows(db, listRow, `${LIST_SQL} WHERE ${NOT_TRASHED} ORDER BY c.name COLLATE NOCASE, c.id LIMIT ${SEARCH_LIMIT}`);
        return rows.map(toListItem);
      }
      const namePattern = likeContains(normalizeLabel(trimmed));
      const idPattern = likeContains(compactGstin(trimmed) ?? normalizeLabel(trimmed).toUpperCase());
      const rows = await selectRows(
        db,
        listRow,
        `SELECT DISTINCT c.id, c.name, c.gstin, c.state_code, c.is_active, b.state AS billing_state
         FROM customers c
         LEFT JOIN customer_addresses b ON b.customer_id = c.id AND b.kind = 'BILLING'
         LEFT JOIN customer_aliases a ON a.customer_id = c.id
         LEFT JOIN customer_contacts ct ON ct.customer_id = c.id
         WHERE ${NOT_TRASHED}
           AND (c.name_normalized LIKE ?1 ESCAPE '~'
            OR a.alias_normalized LIKE ?1 ESCAPE '~'
            OR lower(ifnull(ct.contact_name, '')) LIKE ?1 ESCAPE '~'
            OR ifnull(c.gstin, '') LIKE ?2 ESCAPE '~'
            OR ifnull(c.pan, '') LIKE ?2 ESCAPE '~')
         ORDER BY c.name COLLATE NOCASE, c.id
         LIMIT ${SEARCH_LIMIT}`,
        [namePattern, idPattern],
      );
      return rows.map(toListItem);
    },

    async similarNames(normalizedName, exceptId) {
      if (normalizedName.length < 4) return [];
      const rows = await selectRows(
        db,
        matchRow,
        `SELECT c.id, c.name, c.gstin, b.city, c.is_active, c.name_normalized = ?1 AS exact_name FROM customers c
         LEFT JOIN customer_addresses b ON b.customer_id = c.id AND b.kind = 'BILLING'
         WHERE (?2 IS NULL OR c.id != ?2)
           AND (
             c.name_normalized = ?1
             OR instr(c.name_normalized, ?1) > 0
             OR (length(c.name_normalized) >= 4 AND instr(?1, c.name_normalized) > 0)
             OR EXISTS (SELECT 1 FROM customer_aliases a WHERE a.customer_id = c.id AND a.alias_normalized = ?1)
           )
         ORDER BY c.name_normalized = ?1 DESC, c.name COLLATE NOCASE, c.id
         LIMIT 5`,
        [normalizedName, exceptId],
      );
      return rows.map((row) => ({
        id: row.id,
        name: row.name,
        gstin: row.gstin,
        city: row.city,
        isActive: row.is_active,
        exactName: row.exact_name,
      }));
    },

    async dependencies(id) {
      // Documents already deleted permanently (tombstones) no longer block; see docs/trash.md.
      const documents = await selectOptional(
        db,
        countRow,
        "SELECT count(*) AS n FROM documents d WHERE (d.customer_id = ? OR EXISTS (SELECT 1 FROM document_versions v WHERE v.document_id = d.id AND v.revision_customer_id = ?)) AND NOT EXISTS (SELECT 1 FROM trash_purged p WHERE p.entity_type = 'document' AND p.entity_id = d.id)",
        [id, id],
      );
      const evidence = await selectOptional(
        db,
        countRow,
        "SELECT count(*) AS n FROM historical_document_links WHERE entity_type = 'customer' AND entity_id = ?",
        [id],
      );
      return { documents: documents?.n ?? 0, evidence: evidence?.n ?? 0 };
    },

    async trash(id, at, userId) {
      await db.execute("INSERT INTO customer_trash (customer_id, trashed_at, user_id) VALUES (?, ?, ?)", [id, at, userId]);
    },

    async restore(id) {
      await db.execute(
        "DELETE FROM customer_trash WHERE customer_id = ? AND NOT EXISTS (SELECT 1 FROM trash_purged p WHERE p.entity_type = 'customer' AND p.entity_id = customer_id)",
        [id],
      );
    },

    async delete(id) {
      const kept = await selectOptional(db, countRow, "SELECT count(*) AS n FROM documents d WHERE (d.customer_id = ? OR EXISTS (SELECT 1 FROM document_versions v WHERE v.document_id = d.id AND v.revision_customer_id = ?))", [id, id]);
      if ((kept?.n ?? 0) > 0) {
        // Only tombstoned documents point here; they are immutable, so the row stays hidden for good.
        await db.execute(
          "INSERT OR IGNORE INTO trash_purged (entity_type, entity_id, purged_at, user_id) VALUES ('customer', ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), NULL)",
          [id],
        );
        await db.execute("UPDATE customers SET gstin = NULL, pan = NULL WHERE id = ?", [id]);
        return;
      }
      const result = await db.execute("DELETE FROM customers WHERE id = ?", [id]);
      if (result.changes !== 1) throw badRow(`customers ${id} was not deleted.`);
    },

    async listTrash() {
      const rows = await selectRows(
        db,
        trashRow,
        `SELECT c.id, c.name, c.gstin, t.trashed_at FROM customer_trash t JOIN customers c ON c.id = t.customer_id
         WHERE NOT EXISTS (SELECT 1 FROM trash_purged p WHERE p.entity_type = 'customer' AND p.entity_id = c.id)
         ORDER BY t.trashed_at DESC, c.id`,
      );
      return rows.map((row) => ({ id: row.id, name: row.name, gstin: row.gstin, trashedAt: row.trashed_at }));
    },
  };
}

function toListItem(row: z.output<typeof listRow>): CustomerListItem {
  return {
    id: row.id,
    name: row.name,
    gstin: row.gstin,
    stateCode: optionalStateCode(row.state_code),
    billingState: row.billing_state,
    isActive: row.is_active,
  };
}
