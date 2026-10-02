import type { SqlDatabase, SqlExecutor } from "@/core/database";
import { createUlid } from "@/core/ids";
import { parseRupeesToPaise } from "@/core/money";
import { recordAudit } from "@/modules/audit/data/audit-log";
import { normalizeLabel } from "@/modules/customers/domain/normalize";
import type { EvidenceStatus, HistoricalFieldKey } from "../domain/model";
import * as repo from "../evidence/repository";

async function note(tx: SqlExecutor, action: string, documentId: string, summary: string, detail: Record<string, string>): Promise<void> {
  await recordAudit(tx, {
    id: createUlid(),
    userId: null,
    action,
    entityType: "historical_document",
    entityId: documentId,
    summary,
    oldValue: null,
    newValue: JSON.stringify(detail),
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

export async function setEvidenceStatus(db: SqlDatabase, id: string, status: Extract<EvidenceStatus, "VERIFIED" | "REJECTED">, at: string): Promise<void> {
  await db.transaction(async (tx) => {
    await repo.setStatus(tx, id, status, at);
    await note(
      tx,
      status === "VERIFIED" ? "historical.verify" : "historical.reject",
      id,
      status === "VERIFIED" ? "Historical evidence verified" : "Historical evidence rejected",
      { status },
    );
  }, { label: "historical.review" });
}

export async function correctEvidenceField(
  db: SqlDatabase,
  documentId: string,
  key: HistoricalFieldKey,
  value: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    await repo.correctField(tx, documentId, key, value);
    await note(tx, "historical.correct", documentId, "Historical field corrected", { field: key });
    if (key === "unit_price") {
      let paise: number | null;
      try {
        paise = parseRupeesToPaise(value);
      } catch {
        paise = null;
      }
      const document = await repo.getEvidence(tx, documentId);
      const label = document?.fields.find((field) => field.key === "product_name")?.value ?? document?.filename ?? "";
      await repo.replacePrice(tx, documentId, paise, label);
    }
  }, { label: "historical.correct" });
}

export async function linkEvidence(
  db: SqlDatabase,
  documentId: string,
  entityType: "customer" | "product",
  entityId: string,
  at: string,
  linkId: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    await repo.linkEntity(tx, { id: linkId, documentId, entityType, entityId, linkedAt: at });
    await note(tx, "historical.link", documentId, "Historical evidence linked", { entityType, entityId });
  }, { label: "historical.link" });
}
