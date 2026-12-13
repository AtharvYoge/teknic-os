import { canTransition } from "./planning";

export const MO_STATUSES = ["DRAFT", "PLANNED", "RELEASED", "IN_PROGRESS", "ON_HOLD", "COMPLETED", "CANCELLED"] as const;
export type MoStatus = (typeof MO_STATUSES)[number];

export const PO_STATUSES = ["DRAFT", "ISSUED", "PARTIALLY_RECEIVED", "RECEIVED", "CANCELLED"] as const;
export type PoStatus = (typeof PO_STATUSES)[number];

const MO_EDGES: Record<MoStatus, readonly MoStatus[]> = {
  DRAFT: ["PLANNED", "RELEASED", "CANCELLED"],
  PLANNED: ["DRAFT", "RELEASED", "CANCELLED"],
  RELEASED: ["IN_PROGRESS", "ON_HOLD", "COMPLETED", "CANCELLED"],
  IN_PROGRESS: ["ON_HOLD", "COMPLETED", "CANCELLED"],
  ON_HOLD: ["RELEASED", "IN_PROGRESS", "CANCELLED"],
  COMPLETED: [],
  CANCELLED: [],
};

const PO_EDGES: Record<PoStatus, readonly PoStatus[]> = {
  DRAFT: ["ISSUED", "CANCELLED"],
  ISSUED: ["PARTIALLY_RECEIVED", "RECEIVED", "CANCELLED"],
  PARTIALLY_RECEIVED: ["PARTIALLY_RECEIVED", "RECEIVED"],
  RECEIVED: [],
  CANCELLED: [],
};

export function assertMoTransition(from: MoStatus, to: MoStatus): void {
  if (!canTransition(from, to, MO_EDGES)) {
    throw new Error(`${from}->${to}`);
  }
}

export function assertPoTransition(from: PoStatus, to: PoStatus): void {
  if (!canTransition(from, to, PO_EDGES)) {
    throw new Error(`${from}->${to}`);
  }
}
