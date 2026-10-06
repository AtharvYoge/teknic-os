import type { SqlDatabase, SqlExecutor } from "@/core/database";
import { createUlid } from "@/core/ids";
import { recordAudit } from "@/modules/audit/data/audit-log";
import type { Actor } from "@/modules/identity/access";
import { normalizeLabel } from "@/modules/customers/domain/normalize";
import type { EvidenceStatus, HistoricalFieldKey } from "../domain/model";
import * as repo from "../evidence/repository";
import { observedPaise } from "../extraction/fields";

type AuditJson = Record<string, string | number | null>;

async function note(
  tx: SqlExecutor,
  action: string,
  documentId: string,
  summary: string,
  change: { oldValue: AuditJson | null; newValue: AuditJson },
  actor: Actor | null,
): Promise<void> {
  await recordAudit(tx, {
    id: createUlid(),
    userId: actor?.id ?? null,
    actorName: actor?.displayName ?? null,
    action,
    entityType: "historical_document",
    entityId: documentId,
    summary,
    oldValue: change.oldValue ? JSON.stringify(change.oldValue) : null,
    newValue: JSON.stringify(change.newValue),
  });
}

export interface NameCandidate {
  id: string;
  name: string;
}

/** Possible matches only. Nothing is written, and more than one hit is not reduced to the first. */
export function suggestLinks(extracted: string, candidates: readonly NameCandidate[]): readonly NameCandidate[] {
  const wanted = normalizeLabel(extracted);
  if (wanted.length < 3) return [];
  return candidates.filter((candidate) => {
    const name = normalizeLabel(candidate.name);
    return name.includes(wanted) || wanted.includes(name);
  });
}

export async function setEvidenceStatus(
  db: SqlDatabase,
  id: string,
  status: Extract<EvidenceStatus, "VERIFIED" | "REJECTED">,
  at: string,
  actor: Actor | null = null,
): Promise<void> {
  await db.transaction(async (tx) => {
    const previous = await repo.evidenceStatus(tx, id);
    if (!previous) return;
    await repo.setStatus(tx, id, status, at);
    await note(tx, status === "VERIFIED" ? "historical.verify" : "historical.reject", id, status === "VERIFIED" ? "Historical evidence verified" : "Historical evidence rejected", {
      oldValue: { status: previous },
      newValue: { status },
    }, actor);
  }, { label: "historical.review" });
}

async function priceAfterCorrection(tx: SqlExecutor, documentId: string, value: string): Promise<void> {
  const document = await repo.getEvidence(tx, documentId);
  const label = document?.fields.find((field) => field.key === "product_name")?.value ?? document?.filename ?? "";
  await repo.replacePrice(tx, documentId, observedPaise(value), label);
}

export async function correctEvidenceField(
  db: SqlDatabase,
  documentId: string,
  key: HistoricalFieldKey,
  value: string,
  actor: Actor | null = null,
): Promise<void> {
  await db.transaction(async (tx) => {
    const previous = await repo.readField(tx, documentId, key);
    if (!previous) return;
    await repo.correctField(tx, documentId, key, value);
    await note(tx, "historical.correct", documentId, "Historical field corrected", {
      oldValue: { field: key, value: previous.value, page: previous.page },
      newValue: { field: key, value, page: previous.page },
    }, actor);
    if (key === "unit_price") await priceAfterCorrection(tx, documentId, value);
  }, { label: "historical.correct" });
}

export async function acceptEvidenceField(db: SqlDatabase, documentId: string, key: HistoricalFieldKey, actor: Actor | null = null): Promise<void> {
  await db.transaction(async (tx) => {
    const previous = await repo.readField(tx, documentId, key);
    if (!previous) return;
    await repo.acceptField(tx, documentId, key);
    await note(tx, "historical.field_accept", documentId, "Historical field accepted", {
      oldValue: { field: key, status: previous.fieldStatus, value: previous.value },
      newValue: { field: key, status: "CONFIRMED", value: previous.value },
    }, actor);
  }, { label: "historical.field_accept" });
}

export async function rejectEvidenceField(db: SqlDatabase, documentId: string, key: HistoricalFieldKey, actor: Actor | null = null): Promise<void> {
  await db.transaction(async (tx) => {
    const previous = await repo.readField(tx, documentId, key);
    if (!previous) return;
    await repo.rejectField(tx, documentId, key);
    await note(tx, "historical.field_reject", documentId, "Historical field rejected", {
      oldValue: { field: key, status: previous.fieldStatus, value: previous.value },
      newValue: { field: key, status: "REJECTED", value: previous.value },
    }, actor);
  }, { label: "historical.field_reject" });
}

export async function linkEvidence(
  db: SqlDatabase,
  documentId: string,
  entityType: "customer" | "product",
  entityId: string,
  at: string,
  linkId: string,
  actor: Actor | null = null,
): Promise<void> {
  await db.transaction(async (tx) => {
    const previous = (await repo.linksOf(tx, documentId)).find((link) => link.entityType === entityType);
    await repo.linkEntity(tx, { id: linkId, documentId, entityType, entityId, linkedAt: at });
    await note(tx, "historical.link", documentId, "Historical evidence linked", {
      oldValue: previous ? { entityType, entityId: previous.entityId } : null,
      newValue: { entityType, entityId },
    }, actor);
  }, { label: "historical.link" });
}

export async function unlinkEvidence(db: SqlDatabase, documentId: string, entityType: "customer" | "product", actor: Actor | null = null): Promise<void> {
  await db.transaction(async (tx) => {
    const removed = await repo.unlinkEntity(tx, documentId, entityType);
    if (!removed) return;
    await note(tx, "historical.unlink", documentId, "Historical evidence unlinked", {
      oldValue: { entityType, entityId: removed },
      newValue: { entityType, entityId: null },
    }, actor);
  }, { label: "historical.unlink" });
}
