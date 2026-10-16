import { z } from "zod";
import { column, selectRows } from "@/core/database";
import { createUlid } from "@/core/ids";
import { logger } from "@/core/logging";
import { toAppError } from "@/core/errors";
import { recordAudit } from "@/modules/audit";
import { emptySearch } from "@/modules/documents";
import type { AppServices } from "./services";

/** How long something stays in Trash before the clean-up acts on it. */
export const TRASH_RETENTION_DAYS = 30;
/** How often the running app checks, after the check at sign-in. */
export const TRASH_RETENTION_INTERVAL_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface RetentionActor {
  id: string;
  displayName: string;
  role: "OWNER" | "STAFF";
}

export interface RetentionOutcome {
  /** Customers deleted permanently (unused, 30+ days in Trash). */
  customersDeleted: string[];
  /** Documents whose leftover PDFs were removed. The records stay in Trash. */
  documentsCleaned: string[];
  /** Items left alone because a file step failed or the item was in use again. */
  skipped: { kind: "customer" | "document"; id: string; reason: string }[];
}

const clockRow = z.object({ now: column.text() });

/** The database clock (not the webview clock) decides what is old enough. */
export async function databaseNow(services: AppServices): Promise<string> {
  const rows = await selectRows(services.db, clockRow, "SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now') AS now");
  const now = rows[0]?.now;
  if (!now) throw new Error("The database returned no time.");
  return now;
}

/** Whole days left before `trashedAt` reaches the retention limit at `now` (0 when it is due). */
export function daysLeftInTrash(trashedAt: string, now: number): number {
  const due = Date.parse(trashedAt) + TRASH_RETENTION_DAYS * DAY_MS;
  return Math.max(0, Math.ceil((due - now) / DAY_MS));
}

/**
 * One clean-up pass. Owner only (anyone else gets an empty result, and the services refuse staff
 * anyway). Acts only on what has been in Trash for 30 days by the database clock:
 *   - a customer nothing refers to: its folder files are removed first, and only if that works the
 *     customer is deleted permanently (one `trash.customer_purged` audit row);
 *   - an issued document: only leftover PDFs are removed. The record, its number, versions and
 *     audit history are never deleted. Documents are never purged from the database.
 * Drafts, historical evidence, originals, backups, the audit log and users are not touched here.
 */
export async function runTrashRetention(
  services: AppServices,
  actor: RetentionActor,
  clock: () => Promise<string> = () => databaseNow(services),
): Promise<RetentionOutcome> {
  const outcome: RetentionOutcome = { customersDeleted: [], documentsCleaned: [], skipped: [] };
  if (actor.role !== "OWNER") return outcome;
  const cutoff = Date.parse(await clock()) - TRASH_RETENTION_DAYS * DAY_MS;
  const due = (trashedAt: string | null) => trashedAt !== null && Date.parse(trashedAt) <= cutoff;

  for (const customer of await services.customers.trash()) {
    if (!due(customer.trashedAt)) continue;
    if (customer.dependencies.documents > 0 || customer.dependencies.evidence > 0) continue;
    try {
      const files = await services.documents.removeCustomerFiles(customer.id);
      await services.customers.deletePermanently(customer.id);
      await services.db.transaction(
        (tx) =>
          recordAudit(tx, {
            id: createUlid(),
            userId: actor.id,
            actorName: actor.displayName,
            action: "trash.customer_purged",
            entityType: "customer",
            entityId: customer.id,
            summary: "Deleted an unused customer permanently after 30 days in Trash",
            oldValue: JSON.stringify({ name: customer.name, trashedAt: customer.trashedAt }),
            newValue: JSON.stringify({ removedFiles: files.removed, keptFiles: files.kept }),
          }),
        { label: "trash.customer_purged" },
      );
      outcome.customersDeleted.push(customer.id);
    } catch (cause) {
      // A failed file step keeps the customer in Trash; the next pass tries again.
      outcome.skipped.push({ kind: "customer", id: customer.id, reason: toAppError(cause).code });
    }
  }

  for (const item of await services.documents.search({ ...emptySearch(), trashed: true })) {
    if (!due(item.trashedAt)) continue;
    try {
      const removed = await services.documents.purgeTrashedFiles(item.id);
      if (removed.length > 0) outcome.documentsCleaned.push(item.id);
    } catch (cause) {
      outcome.skipped.push({ kind: "document", id: item.id, reason: toAppError(cause).code });
    }
  }
  return outcome;
}

/**
 * Runs a pass now and then every hour until stopped. A pass never overlaps the previous one, and a
 * failure is logged without stopping the schedule. Returns the function that stops it.
 */
export function startTrashRetention(
  services: AppServices,
  actor: RetentionActor,
  intervalMs: number = TRASH_RETENTION_INTERVAL_MS,
): () => void {
  if (actor.role !== "OWNER") return () => undefined;
  let running = false;
  let stopped = false;
  const pass = () => {
    if (running || stopped) return;
    running = true;
    runTrashRetention(services, actor)
      .then((outcome) => {
        if (outcome.customersDeleted.length + outcome.documentsCleaned.length + outcome.skipped.length > 0) {
          logger.info("Trash clean-up", {
            customersDeleted: outcome.customersDeleted.length,
            documentsCleaned: outcome.documentsCleaned.length,
            skipped: outcome.skipped.length,
          });
        }
      })
      .catch((cause: unknown) => {
        logger.error("Trash clean-up failed", { code: toAppError(cause).code });
      })
      .finally(() => {
        running = false;
      });
  };
  pass();
  const timer = setInterval(pass, intervalMs);
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
