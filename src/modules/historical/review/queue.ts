import type { EvidenceDocument } from "../domain/model";

export const QUEUE_FILTERS = ["all", "REVIEW_REQUIRED", "IMPORTED", "VERIFIED", "REJECTED", "failed", "unreadable"] as const;
export type QueueFilter = (typeof QUEUE_FILTERS)[number];

export const QUEUE_SORTS = ["newest", "oldest", "confidence", "documentDate", "filename"] as const;
export type QueueSort = (typeof QUEUE_SORTS)[number];

export function isQueueFilter(value: string): value is QueueFilter {
  return QUEUE_FILTERS.some((item) => item === value);
}

export function isQueueSort(value: string): value is QueueSort {
  return QUEUE_SORTS.some((item) => item === value);
}

export interface QueueOptions {
  filter: QueueFilter;
  sort: QueueSort;
  query: string;
}

function byText(left: string, right: string): number {
  const a = left.toLowerCase();
  const b = right.toLowerCase();
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function confidenceOf(document: EvidenceDocument): number {
  if (document.fields.length === 0) return document.classificationConfidence;
  let lowest = document.fields[0]?.confidence ?? document.classificationConfidence;
  for (const field of document.fields) {
    if (field.confidence < lowest) lowest = field.confidence;
  }
  return lowest;
}

function matchesFilter(document: EvidenceDocument, filter: QueueFilter): boolean {
  if (filter === "all") return true;
  if (filter === "failed" || filter === "unreadable") return document.extraction === filter;
  return document.status === filter;
}

function haystack(document: EvidenceDocument): string {
  const parts = [
    document.filename,
    document.sourcePath,
    document.documentNumber ?? "",
    document.documentDate ?? "",
    document.classification,
    document.status,
    document.extraction,
  ];
  for (const field of document.fields) {
    parts.push(field.value, field.originalValue ?? "", field.key);
  }
  return parts.join("\n").toLowerCase();
}

function matchesQuery(document: EvidenceDocument, query: string): boolean {
  if (query === "") return true;
  return haystack(document).includes(query);
}

function compareDate(left: string | null, right: string | null): number {
  if (left === right) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  if (left < right) return 1;
  return -1;
}

function compare(left: EvidenceDocument, right: EvidenceDocument, sort: QueueSort): number {
  if (sort === "oldest") return byText(left.importedAt, right.importedAt);
  if (sort === "confidence") return confidenceOf(left) - confidenceOf(right);
  if (sort === "documentDate") return compareDate(left.documentDate, right.documentDate);
  if (sort === "filename") return byText(left.filename, right.filename);
  return byText(right.importedAt, left.importedAt);
}

/** In-memory review queue over documents the vault already loaded. Lowest confidence sorts first. */
export function reviewQueue(documents: readonly EvidenceDocument[], options: QueueOptions): EvidenceDocument[] {
  const query = options.query.trim().toLowerCase();
  const visible = documents.filter((document) => matchesFilter(document, options.filter) && matchesQuery(document, query));
  return [...visible].sort((left, right) => compare(left, right, options.sort) || byText(left.id, right.id));
}
