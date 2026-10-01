import type { SqlDatabase, SqlExecutor } from "@/core/database";
import { createUlid } from "@/core/ids";
import { recordAudit, type NewAuditRecord } from "@/modules/audit";
import { createDocumentRepository, type DocumentRepository } from "../data/document-repository";
import { documentNotFound } from "../domain/errors";
import type { CommercialDocument } from "../domain/model";

export interface DocumentClock {
  ulid: () => string;
  /** ISO-8601 instant. The business date is derived from it in India time. */
  now: () => string;
}

/** Shared by the document services. Each service entry point opens its own transaction. */
export interface DocumentDeps {
  db: SqlDatabase;
  repositoryFor: (executor: SqlExecutor) => DocumentRepository;
  audit: (tx: SqlExecutor, record: NewAuditRecord) => Promise<void>;
  clock: DocumentClock;
}

export function defaultDocumentDeps(db: SqlDatabase, overrides: Partial<Omit<DocumentDeps, "db">> = {}): DocumentDeps {
  return {
    db,
    repositoryFor: overrides.repositoryFor ?? createDocumentRepository,
    audit: overrides.audit ?? recordAudit,
    clock: overrides.clock ?? { ulid: () => createUlid(), now: () => new Date().toISOString() },
  };
}

export async function requireDocument(repository: DocumentRepository, id: string): Promise<CommercialDocument> {
  const document = await repository.load(id);
  if (!document) throw documentNotFound(id);
  return document;
}

export function auditRecord(
  deps: DocumentDeps,
  action: string,
  documentId: string,
  summary: string,
  oldValue: unknown,
  newValue: unknown,
): NewAuditRecord {
  return {
    id: deps.clock.ulid(),
    userId: null,
    action,
    entityType: "document",
    entityId: documentId,
    summary,
    oldValue: oldValue === null ? null : JSON.stringify(oldValue),
    newValue: newValue === null ? null : JSON.stringify(newValue),
  };
}
