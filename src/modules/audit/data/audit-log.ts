import type { SqlExecutor } from "@/core/database";

/** One audit row. The caller supplies JSON text already validated by the owning service. */
export interface NewAuditRecord {
  id: string;
  userId: string | null;
  actorName?: string | null;
  action: string;
  entityType: string;
  entityId: string;
  summary: string;
  oldValue: string | null;
  newValue: string | null;
}

/**
 * Writes one audit row on the caller's executor. The caller must be inside the same transaction
 * as the business change: this function never opens one.
 */
export async function recordAudit(tx: SqlExecutor, record: NewAuditRecord): Promise<void> {
  await tx.execute(
    `INSERT INTO audit_logs (id, user_id, actor_name, action, entity_type, entity_id, old_value, new_value, summary)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      record.id,
      record.userId,
      record.actorName ?? null,
      record.action,
      record.entityType,
      record.entityId,
      record.oldValue,
      record.newValue,
      record.summary,
    ],
  );
}
