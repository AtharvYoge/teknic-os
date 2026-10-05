import type { SqlDatabase } from "@/core/database";
import type { EvidenceDocument, HistoricalSearchQuery } from "../domain/model";
import * as repo from "../evidence/repository";
import { queryGrams } from "./grams";

function clause(query: HistoricalSearchQuery): { sql: string; params: (string | number)[] } {
  const params: (string | number)[] = [];
  let sql = "SELECT id FROM historical_documents WHERE 1 = 1";
  if (query.type) {
    sql += " AND classification = ?";
    params.push(query.type);
  }
  if (query.dateFrom) {
    sql += " AND document_date >= ?";
    params.push(query.dateFrom);
  }
  if (query.dateTo) {
    sql += " AND document_date <= ?";
    params.push(query.dateTo);
  }
  if (query.gstin) {
    sql += " AND id IN (SELECT document_id FROM historical_document_fields WHERE field_key = 'customer_gstin' AND value = ?)";
    params.push(query.gstin);
  }
  if (query.status) {
    sql += " AND status = ?";
    params.push(query.status);
  }
  if (query.mode === "keyword") {
    for (const gram of queryGrams(query.query)) {
      sql += " AND id IN (SELECT document_id FROM historical_search_grams WHERE gram = ?)";
      params.push(gram);
    }
    if (query.query.trim() !== "" && queryGrams(query.query).length === 0) sql += " AND 0 = 1";
  }
  if (query.mode === "exact" && query.query.trim() !== "") {
    sql += ` AND (
      lower(ifnull(document_number, '')) = lower(?)
      OR lower(filename) = lower(?)
      OR id IN (SELECT document_id FROM historical_document_fields WHERE lower(value) = lower(?) OR lower(ifnull(original_value, '')) = lower(?))
    )`;
    params.push(query.query.trim(), query.query.trim(), query.query.trim(), query.query.trim());
  }
  const limit = Math.min(Math.max(query.limit, 1), 50);
  const offset = Math.max(query.offset, 0);
  sql += " ORDER BY imported_at DESC, id LIMIT ? OFFSET ?";
  params.push(limit, offset);
  return { sql, params };
}

export async function searchEvidence(db: SqlDatabase, query: HistoricalSearchQuery): Promise<readonly EvidenceDocument[]> {
  const narrowed = Boolean(query.type || query.gstin || query.status || query.dateFrom || query.dateTo);
  if (query.mode === "keyword" && query.query.trim() === "" && !narrowed) return [];
  return db.transaction(async (tx) => {
    const { sql, params } = clause(query);
    const ids = await repo.searchIds(tx, sql, params);
    const documents: EvidenceDocument[] = [];
    for (const id of ids) {
      const document = await repo.getEvidence(tx, id);
      if (document) documents.push(document);
    }
    return documents;
  }, { label: "historical.search" });
}
