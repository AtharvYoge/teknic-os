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
import { openAccess, type Access } from "@/modules/identity/access";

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

export function createHistoricalService(db: SqlDatabase, access: Access = openAccess()): HistoricalService {
  const actor = () => access.allow("historical.review");
  return {
    importFolder: (root, files, options) => importFolder(db, files, root, options),
    get: (id) => db.transaction((tx) => repo.getEvidence(tx, id), { label: "historical.get" }),
    list: (limit = 50, offset = 0) => db.transaction((tx) => repo.listEvidence(tx, limit, offset), { label: "historical.list" }),
    search: (query) => searchEvidence(db, query),
    prices: (productLabel) => db.transaction((tx) => repo.pricesForLabel(tx, productLabel), { label: "historical.prices" }),
    verify: async (id, at) => setEvidenceStatus(db, id, "VERIFIED", at, await actor()),
    reject: async (id, at) => setEvidenceStatus(db, id, "REJECTED", at, await actor()),
    correct: async (id, key, value) => correctEvidenceField(db, id, key, value, await actor()),
    acceptField: async (id, key) => acceptEvidenceField(db, id, key, await actor()),
    rejectField: async (id, key) => rejectEvidenceField(db, id, key, await actor()),
    suggestions: suggestLinks,
    link: async (documentId, entityType, entityId, at, linkId) => linkEvidence(db, documentId, entityType, entityId, at, linkId, await actor()),
    unlink: async (documentId, entityType) => unlinkEvidence(db, documentId, entityType, await actor()),
    links: (documentId) => db.transaction((tx) => repo.linksOf(tx, documentId), { label: "historical.links" }),
    citation: cite,
  };
}
