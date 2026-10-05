import type { SqlDatabase } from "@/core/database";
import type { EvidenceDocument, HistoricalFileSource, HistoricalSearchQuery, ImportProgress, PriceObservation } from "../domain/model";
import * as repo from "../evidence/repository";
import { importFolder, type ImportOptions } from "../import/run-import";
import { searchEvidence } from "../search/query";
import {
  acceptEvidenceField,
  correctEvidenceField,
  linkEvidence,
  rejectEvidenceField,
  setEvidenceStatus,
  suggestLinks,
  unlinkEvidence,
  type NameCandidate,
} from "../verification/review";
import { cite } from "../provenance/cite";

export interface HistoricalService {
  importFolder(root: string, files: HistoricalFileSource, options?: ImportOptions): Promise<ImportProgress>;
  get(id: string): Promise<EvidenceDocument | null>;
  list(limit?: number, offset?: number): Promise<readonly EvidenceDocument[]>;
  search(query: HistoricalSearchQuery): Promise<readonly EvidenceDocument[]>;
  prices(productLabel: string): Promise<readonly PriceObservation[]>;
  verify(id: string, at: string): Promise<void>;
  reject(id: string, at: string): Promise<void>;
  correct(id: string, key: EvidenceDocument["fields"][number]["key"], value: string): Promise<void>;
  acceptField(id: string, key: EvidenceDocument["fields"][number]["key"]): Promise<void>;
  rejectField(id: string, key: EvidenceDocument["fields"][number]["key"]): Promise<void>;
  suggestions(extracted: string, candidates: readonly NameCandidate[]): readonly NameCandidate[];
  link(documentId: string, entityType: "customer" | "product", entityId: string, at: string, linkId: string): Promise<void>;
  unlink(documentId: string, entityType: "customer" | "product"): Promise<void>;
  links(documentId: string): Promise<readonly { entityType: "customer" | "product"; entityId: string }[]>;
  citation(document: EvidenceDocument, page: number | null): string;
}

export function createHistoricalService(db: SqlDatabase): HistoricalService {
  return {
    importFolder: (root, files, options) => importFolder(db, files, root, options),
    get: (id) => db.transaction((tx) => repo.getEvidence(tx, id), { label: "historical.get" }),
    list: (limit = 50, offset = 0) => db.transaction((tx) => repo.listEvidence(tx, limit, offset), { label: "historical.list" }),
    search: (query) => searchEvidence(db, query),
    prices: (productLabel) => db.transaction((tx) => repo.pricesForLabel(tx, productLabel), { label: "historical.prices" }),
    verify: (id, at) => setEvidenceStatus(db, id, "VERIFIED", at),
    reject: (id, at) => setEvidenceStatus(db, id, "REJECTED", at),
    correct: (id, key, value) => correctEvidenceField(db, id, key, value),
    acceptField: (id, key) => acceptEvidenceField(db, id, key),
    rejectField: (id, key) => rejectEvidenceField(db, id, key),
    suggestions: suggestLinks,
    link: (documentId, entityType, entityId, at, linkId) => linkEvidence(db, documentId, entityType, entityId, at, linkId),
    unlink: (documentId, entityType) => unlinkEvidence(db, documentId, entityType),
    links: (documentId) => db.transaction((tx) => repo.linksOf(tx, documentId), { label: "historical.links" }),
    citation: cite,
  };
}
