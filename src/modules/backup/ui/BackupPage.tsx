import { useState } from "react";
import { useTranslation } from "react-i18next";
import { PageHeader } from "@/components/ui/PageHeader";
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";
import { useFormat } from "@/app/use-format";
import {
  BackupFailure,
  createBusinessBackup,
  inspectBusinessBackup,
  restoreBusinessBackup,
  type BackupReport,
  type InspectedBackup,
  type RestoreReport,
} from "@/core/platform/backup";
import { isTauri } from "@/core/platform/tauri";

function failureText(cause: unknown, t: (key: "backup.destinationRejected" | "backup.incompatible" | "backup.corrupt" | "backup.incomplete" | "backup.failed" | "backup.desktopOnly" | "backup.ownerOnly") => string): string {
  const code = cause instanceof BackupFailure ? cause.code : "unavailable";
  if (code === "destination") return t("backup.destinationRejected");
  if (code === "incompatible") return t("backup.incompatible");
  if (code === "corrupt") return t("backup.corrupt");
  if (code === "incomplete") return t("backup.incomplete");
  if (code === "failed") return t("backup.failed");
  if (code === "forbidden") return t("backup.ownerOnly");
  return t("backup.desktopOnly");
}

function compatibilityText(value: InspectedBackup["compatibility"], t: (key: "backup.compatible" | "backup.needsMigration" | "backup.incompatible" | "backup.corrupt" | "backup.incomplete") => string): string {
  if (value === "compatible") return t("backup.compatible");
  if (value === "needsMigration") return t("backup.needsMigration");
  if (value === "incompatible") return t("backup.incompatible");
  if (value === "corrupt") return t("backup.corrupt");
  return t("backup.incomplete");
}

export function BackupPage() {
  const { t } = useTranslation();
  const format = useFormat();
  const [destination, setDestination] = useState("");
  const [restorePath, setRestorePath] = useState("");
  const [busy, setBusy] = useState<"create" | "inspect" | "restore" | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [created, setCreated] = useState<BackupReport | null>(null);
  const [inspected, setInspected] = useState<InspectedBackup | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [restored, setRestored] = useState<RestoreReport | null>(null);

  const canRestore = inspected?.compatibility === "compatible" || inspected?.compatibility === "needsMigration";

  function create() {
    setBusy("create");
    setError(null);
    setCreated(null);
    createBusinessBackup(destination.trim())
      .then((report) => {
        setCreated(report);
        setBusy(null);
      })
      .catch((cause: unknown) => {
        setError(cause);
        setBusy(null);
      });
  }

  function inspect() {
    setBusy("inspect");
    setError(null);
    setInspected(null);
    setRestored(null);
    setConfirmed(false);
    inspectBusinessBackup(restorePath.trim())
      .then((report) => {
        setInspected(report);
        setBusy(null);
      })
      .catch((cause: unknown) => {
        setError(cause);
        setBusy(null);
      });
  }

  function restore() {
    setBusy("restore");
    setError(null);
    restoreBusinessBackup(restorePath.trim())
      .then((report) => {
        setRestored(report);
        setBusy(null);
        if (isTauri()) window.location.reload();
      })
      .catch((cause: unknown) => {
        setError(cause);
        setBusy(null);
      });
  }

  return (
    <div>
      <PageHeader title={t("backup.title")} subtitle={t("backup.subtitle")} />
      <p className="mb-4 text-xs text-amber-800">{t("backup.notEncrypted")}</p>
      {error !== null && <p className="mb-4 text-sm text-red-700">{failureText(error, t)}</p>}

      <Panel title={t("backup.title")} description={t("backup.destinationHint")} className="mb-4">
        <div className="space-y-3 p-4">
          <label className="block text-xs font-medium text-zinc-700">
            {t("backup.destination")}
            <input
              className="mt-1 w-full rounded border border-zinc-300 px-2 py-1.5 text-sm"
              value={destination}
              onChange={(event) => { setDestination(event.target.value); }}
            />
          </label>
          <Button variant="primary" disabled={busy !== null || destination.trim() === ""} onClick={create}>
            {busy === "create" ? t("backup.creating") : t("backup.create")}
          </Button>
          {created && (
            <dl className="grid grid-cols-[8rem_1fr] gap-y-1 text-sm">
              <dt className="text-zinc-500">{t("backup.path")}</dt>
              <dd>{created.path}</dd>
              <dt className="text-zinc-500">{t("backup.createdAt")}</dt>
              <dd>{format.dateTime(created.createdAt)}</dd>
              <dt className="text-zinc-500">{t("backup.size")}</dt>
              <dd>{format.number(created.totalBytes)}</dd>
              <dt className="text-zinc-500">{t("backup.files")}</dt>
              <dd>{format.number(created.fileCount)}</dd>
              <dt className="text-zinc-500">{t("backup.integrity")}</dt>
              <dd>{created.integrity === "ok" ? t("backup.integrityOk") : created.integrity}</dd>
              <dt className="text-zinc-500">{t("backup.schema")}</dt>
              <dd>{format.number(created.schemaVersion)}</dd>
            </dl>
          )}
        </div>
      </Panel>

      <Panel title={t("backup.restoreTitle")} description={t("backup.restoreDescription")}>
        <div className="space-y-3 p-4">
          <label className="block text-xs font-medium text-zinc-700">
            {t("backup.restorePath")}
            <input
              className="mt-1 w-full rounded border border-zinc-300 px-2 py-1.5 text-sm"
              value={restorePath}
              onChange={(event) => { setRestorePath(event.target.value); }}
            />
          </label>
          <Button disabled={busy !== null || restorePath.trim() === ""} onClick={inspect}>
            {busy === "inspect" ? t("backup.inspecting") : t("backup.inspect")}
          </Button>
          {inspected && (
            <div className="space-y-2 text-sm">
              <dl className="grid grid-cols-[8rem_1fr] gap-y-1">
                <dt className="text-zinc-500">{t("backup.compatibility")}</dt>
                <dd>{compatibilityText(inspected.compatibility, t)}</dd>
                <dt className="text-zinc-500">{t("backup.createdAt")}</dt>
                <dd>{format.dateTime(inspected.manifest.createdAt)}</dd>
                <dt className="text-zinc-500">{t("backup.schema")}</dt>
                <dd>{format.number(inspected.manifest.schemaVersion)}</dd>
                <dt className="text-zinc-500">{t("backup.appVersion")}</dt>
                <dd>{inspected.manifest.applicationVersion}</dd>
                <dt className="text-zinc-500">{t("backup.components")}</dt>
                <dd>{inspected.manifest.components.join(", ")}</dd>
              </dl>
              {!inspected.manifest.historicalSourceFilesIncluded && (
                <p className="text-xs text-amber-800">{t("backup.sourcesExcluded")}</p>
              )}
              {canRestore && (
                <label className="flex items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={confirmed}
                    onChange={(event) => { setConfirmed(event.target.checked); }}
                  />
                  {t("backup.confirmLabel")}
                </label>
              )}
              {canRestore && (
                <Button variant="primary" disabled={!confirmed || busy !== null} onClick={restore}>
                  {busy === "restore" ? t("backup.restoring") : t("backup.restore")}
                </Button>
              )}
            </div>
          )}
          {restored && (
            <div className="text-sm">
              <p>{t("backup.restored")}</p>
              {restored.safetyBackup !== null && <p className="text-zinc-600">{t("backup.safety")}</p>}
              {restored.migratedFrom !== null && (
                <p>{t("backup.migrated", { from: restored.migratedFrom, to: restored.schemaVersion })}</p>
              )}
              <p>
                {t("backup.integrity")}: {restored.integrity === "ok" ? t("backup.integrityOk") : restored.integrity}
              </p>
            </div>
          )}
        </div>
      </Panel>
    </div>
  );
}
