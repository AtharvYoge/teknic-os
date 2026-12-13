import { z } from "zod";
import { column, selectOptional, type SqlExecutor } from "@/core/database";
import { AppError, type ErrorMessageKey } from "@/core/errors";
import { recordAudit } from "@/modules/audit";
import type { Actor } from "@/modules/identity/access";
import type { MovementType } from "../domain/model";
import type { InventoryClock } from "./clock";

const balanceRow = z.object({
  on_hand_milli: column.milli(),
  reserved_milli: column.milli(),
  value_paise: column.paise(),
});

export interface Balance {
  onHandMilli: number;
  reservedMilli: number;
  valuePaise: number;
}

export function reject(messageKey: ErrorMessageKey, detail: string): never {
  const code = messageKey === "errors.inventoryNotFound" ? "INVENTORY_NOT_FOUND" : "INVENTORY_REJECTED";
  throw new AppError(code, messageKey, { detail });
}

export function wholeMilli(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new AppError("INVALID_QUANTITY", "errors.invalidQuantity", { detail: label });
  }
  return value;
}

export function assertFraction(quantityMilli: number, allowsFraction: boolean): void {
  if (!allowsFraction && quantityMilli % 1000 !== 0) {
    reject("errors.inventoryFraction", "fractional quantity for a whole unit");
  }
}

export async function readBalance(tx: SqlExecutor, itemId: string): Promise<Balance> {
  const row = await selectOptional(
    tx,
    balanceRow,
    "SELECT on_hand_milli, reserved_milli, value_paise FROM inventory_balances WHERE item_id = ?",
    [itemId],
  );
  return {
    onHandMilli: row?.on_hand_milli ?? 0,
    reservedMilli: row?.reserved_milli ?? 0,
    valuePaise: row?.value_paise ?? 0,
  };
}

export async function writeBalance(tx: SqlExecutor, itemId: string, balance: Balance, now: string): Promise<void> {
  if (balance.onHandMilli < 0 || balance.reservedMilli < 0 || balance.valuePaise < 0) {
    reject("errors.inventoryNegative", "balance would become negative");
  }
  await tx.execute(
    `INSERT INTO inventory_balances (item_id, on_hand_milli, reserved_milli, value_paise, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(item_id) DO UPDATE SET
       on_hand_milli = excluded.on_hand_milli,
       reserved_milli = excluded.reserved_milli,
       value_paise = excluded.value_paise,
       updated_at = excluded.updated_at`,
    [itemId, balance.onHandMilli, balance.reservedMilli, balance.valuePaise, now],
  );
}

export async function findOperation(tx: SqlExecutor, key: string): Promise<{ operation: string; entityId: string } | null> {
  const row = await selectOptional(
    tx,
    z.object({ operation: column.text(), entity_id: column.text() }),
    "SELECT operation, entity_id FROM inventory_operations WHERE idempotency_key = ?",
    [key],
  );
  return row ? { operation: row.operation, entityId: row.entity_id } : null;
}

export async function rememberOperation(
  tx: SqlExecutor,
  key: string,
  operation: string,
  entityId: string,
  now: string,
): Promise<void> {
  if (key.trim().length < 8) reject("errors.inventoryDuplicate", "idempotency key is too short");
  await tx.execute(
    "INSERT INTO inventory_operations (idempotency_key, operation, entity_id, created_at) VALUES (?, ?, ?, ?)",
    [key, operation, entityId, now],
  );
}

export async function audit(
  tx: SqlExecutor,
  clock: InventoryClock,
  actor: Actor | null,
  action: string,
  entityId: string,
  summary: string,
  value: unknown,
): Promise<void> {
  await recordAudit(tx, {
    id: clock.ulid(),
    userId: actor?.id ?? null,
    actorName: actor?.displayName ?? null,
    action,
    entityType: "inventory",
    entityId,
    summary,
    oldValue: null,
    newValue: JSON.stringify(value),
  });
}

export async function nextCounter(tx: SqlExecutor, name: string, prefix: string, width: number): Promise<string> {
  const row = await selectOptional(
    tx,
    z.object({ next_value: column.integer() }),
    "SELECT next_value FROM inventory_counters WHERE name = ?",
    [name],
  );
  if (!row) reject("errors.inventoryNotFound", `missing counter ${name}`);
  await tx.execute("UPDATE inventory_counters SET next_value = ? WHERE name = ?", [row.next_value + 1, name]);
  return `${prefix}-${String(row.next_value).padStart(width, "0")}`;
}

export interface MovementDraft {
  itemId: string;
  signedMilli: number;
  movementType: MovementType;
  sourceType: string;
  sourceId: string;
  notes: string | null;
  unitCostPaise: number;
  /** Signed value change. Cleared to the remaining value when stock reaches zero. */
  valuePaise: number;
  idempotencyKey: string;
  allowNegative: boolean;
  reversalOfId?: string | null;
}

/**
 * Inserts one ledger row and updates the cached balance in the same transaction.
 * The insert happens before the cache update so the negative-stock trigger sees the previous on-hand.
 */
export async function postMovement(
  tx: SqlExecutor,
  clock: InventoryClock,
  actor: Actor | null,
  draft: MovementDraft,
): Promise<{ id: string; valuePaise: number }> {
  const existing = await selectOptional(
    tx,
    z.object({ id: column.text(), value_paise: column.integer() }),
    "SELECT id, value_paise FROM stock_movements WHERE idempotency_key = ?",
    [draft.idempotencyKey],
  );
  if (existing) return { id: existing.id, valuePaise: existing.value_paise };

  const item = await selectOptional(
    tx,
    z.object({
      unit_id: column.text(),
      location_id: column.text().nullable(),
      track_stock: column.boolean(),
      allow_negative: column.boolean(),
    }),
    "SELECT unit_id, location_id, track_stock, allow_negative FROM inventory_items WHERE id = ?",
    [draft.itemId],
  );
  if (!item) reject("errors.inventoryNotFound", "item");
  if (!item.track_stock) reject("errors.inventoryClosed", "stock tracking is off for this item");

  const balance = await readBalance(tx, draft.itemId);
  const nextOnHand = balance.onHandMilli + draft.signedMilli;
  if (draft.signedMilli < 0 && !item.allow_negative && !draft.allowNegative && nextOnHand < 0) {
    reject("errors.inventoryNegative", "issue exceeds on-hand");
  }
  let value = draft.valuePaise;
  if (nextOnHand <= 0) value = -balance.valuePaise;
  else if (balance.valuePaise + value < 0) value = -balance.valuePaise;
  const nextValue = nextOnHand <= 0 ? 0 : balance.valuePaise + value;

  const id = clock.ulid();
  const now = clock.now();
  await tx.execute(
    `INSERT INTO stock_movements (
       id, item_id, signed_milli, unit_id, movement_type, source_type, source_id, occurred_at, user_id, notes,
       unit_cost_paise, value_paise, location_id, reversal_of_id, idempotency_key, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      draft.itemId,
      draft.signedMilli,
      item.unit_id,
      draft.movementType,
      draft.sourceType,
      draft.sourceId,
      now,
      actor?.id ?? null,
      draft.notes,
      draft.unitCostPaise,
      value,
      item.location_id,
      draft.reversalOfId ?? null,
      draft.idempotencyKey,
      now,
    ],
  );
  await writeBalance(
    tx,
    draft.itemId,
    { onHandMilli: nextOnHand, reservedMilli: balance.reservedMilli, valuePaise: nextValue },
    now,
  );
  return { id, valuePaise: value };
}

/** Changes reserved quantity. Positive reserves, negative releases. Cache is updated after the ledger insert. */
export async function changeReserved(
  tx: SqlExecutor,
  clock: InventoryClock,
  actor: Actor | null,
  input: {
    itemId: string;
    manufacturingOrderId: string;
    signedMilli: number;
    reason: "RESERVE" | "RELEASE" | "ISSUE";
    idempotencyKey: string;
  },
): Promise<void> {
  if (input.signedMilli === 0) return;
  const existing = await selectOptional(
    tx,
    z.object({ id: column.text() }),
    "SELECT id FROM reservation_entries WHERE idempotency_key = ?",
    [input.idempotencyKey],
  );
  if (existing) return;
  const balance = await readBalance(tx, input.itemId);
  if (input.signedMilli > 0 && balance.onHandMilli - balance.reservedMilli < input.signedMilli) {
    reject("errors.inventoryNegative", "not enough unreserved stock");
  }
  if (input.signedMilli < 0 && balance.reservedMilli + input.signedMilli < 0) {
    reject("errors.inventoryNegative", "reservation would go negative");
  }
  const now = clock.now();
  await tx.execute(
    `INSERT INTO reservation_entries (
       id, item_id, manufacturing_order_id, signed_milli, reason, user_id, idempotency_key, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      clock.ulid(),
      input.itemId,
      input.manufacturingOrderId,
      input.signedMilli,
      input.reason,
      actor?.id ?? null,
      input.idempotencyKey,
      now,
    ],
  );
  await writeBalance(
    tx,
    input.itemId,
    {
      onHandMilli: balance.onHandMilli,
      reservedMilli: balance.reservedMilli + input.signedMilli,
      valuePaise: balance.valuePaise,
    },
    now,
  );
}
