import type { EvidenceFieldView } from "../domain/model";

export interface FieldPresentation {
  printed: string;
  corrected: string | null;
  searchValue: string | null;
  candidates: readonly string[];
}

function alternatives(sourceSpan: string | null): string[] {
  if (!sourceSpan?.includes(" | ")) return [];
  return sourceSpan
    .split(" | ")
    .map((part) => part.trim())
    .filter((part) => part !== "");
}

/** What the operator sees. The stored value stays the search value; a correction keeps the first print. */
export function presentField(field: Pick<EvidenceFieldView, "value" | "originalValue" | "sourceSpan">): FieldPresentation {
  const candidates = alternatives(field.sourceSpan);
  if (field.originalValue !== null) {
    return { printed: field.originalValue, corrected: field.value, searchValue: null, candidates };
  }
  const first = candidates[0];
  if (candidates.length > 1 && first) {
    return {
      printed: first,
      corrected: null,
      searchValue: first === field.value ? null : field.value,
      candidates,
    };
  }
  if (field.sourceSpan && field.sourceSpan !== field.value) {
    return { printed: field.sourceSpan, corrected: null, searchValue: field.value, candidates: [] };
  }
  return { printed: field.value, corrected: null, searchValue: null, candidates: [] };
}
