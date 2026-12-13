import { createUlid } from "@/core/ids";

export interface InventoryClock {
  ulid: () => string;
  now: () => string;
  today: () => string;
}

/** India has no daylight saving. Business dates stay on Asia/Kolkata without a second formatter. */
function businessDate(now = Date.now()): string {
  const shifted = new Date(now + (5 * 60 + 30) * 60 * 1000);
  const month = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const day = String(shifted.getUTCDate()).padStart(2, "0");
  return `${String(shifted.getUTCFullYear())}-${month}-${day}`;
}

export function systemClock(): InventoryClock {
  return {
    ulid: () => createUlid(),
    now: () => new Date().toISOString(),
    today: () => businessDate(),
  };
}
