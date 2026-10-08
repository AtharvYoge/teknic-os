import { useId, useState, type SubmitEvent } from "react";
import { useTranslation } from "react-i18next";
import { useOptionalSession } from "@/app/session-context";
import { Button } from "@/components/ui/Button";
import { Panel } from "@/components/ui/Panel";
import { logger } from "@/core/logging";
import { StorageFailure, isTauri, moveDataFolder, restartApp, type RelocationReport } from "@/core/platform";

/**
 * Owner-only move of the data folder. The host copies, verifies and switches; the old folder stays
 * in place, and a failure leaves the current folder in use.
 */
export function StorageMovePanel() {
  const { t } = useTranslation();
  const formId = useId();
  const session = useOptionalSession();
  const isOwner = !session || session.user.role === "OWNER";
  const [destination, setDestination] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [pending, setPending] = useState(false);
  const [report, setReport] = useState<RelocationReport | null>(null);
  const [failure, setFailure] = useState<StorageFailure | null>(null);

  async function move(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setFailure(null);
    try {
      setReport(await moveDataFolder(destination.trim()));
    } catch (cause) {
      const error = cause instanceof StorageFailure ? cause : new StorageFailure("failed", "", cause);
      logger.error("Could not move the data folder", { code: error.code });
      setFailure(error);
    } finally {
      setPending(false);
    }
  }

  let body;
  if (!isOwner) {
    body = <p className="text-zinc-600">{t("settings.storageMoveOwnerOnly")}</p>;
  } else if (!isTauri()) {
    body = <p className="text-zinc-600">{t("settings.storageMoveDesktopOnly")}</p>;
  } else if (report) {
    body = (
      <div className="flex flex-col items-start gap-3">
        <p className="text-brand-700" role="status">
          {t("settings.storageMoved", { files: report.filesCopied, path: report.newRoot })}
        </p>
        <Button variant="primary" onClick={() => { void restartApp(); }}>
          {t("settings.storageRestart")}
        </Button>
      </div>
    );
  } else {
    body = (
      <form className="flex flex-col gap-3" onSubmit={(event) => { void move(event); }}>
        <label htmlFor={`${formId}-destination`} className="flex flex-col gap-1">
          <span className="font-medium text-zinc-700">{t("settings.storageMoveDestination")}</span>
          <input
            id={`${formId}-destination`}
            value={destination}
            onChange={(event) => { setDestination(event.target.value); }}
            className="h-8 w-full rounded border border-zinc-300 bg-white px-2 font-mono"
            spellCheck={false}
            aria-describedby={`${formId}-hint`}
          />
          <span id={`${formId}-hint`} className="text-zinc-500">
            {t("settings.storageMoveHint")}
          </span>
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={confirmed} onChange={(event) => { setConfirmed(event.target.checked); }} />
          <span>{t("settings.storageMoveConfirm")}</span>
        </label>
        {failure && (
          <p className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-red-800" role="alert">
            {t(`settings.storageErrors.${failure.code}`, { detail: failure.detail })}
          </p>
        )}
        <div>
          <Button type="submit" variant="primary" disabled={pending || !confirmed || destination.trim() === ""}>
            {pending ? t("settings.storageMoving") : t("settings.storageMove")}
          </Button>
        </div>
      </form>
    );
  }

  return (
    <Panel title={t("settings.storageMoveTitle")} description={t("settings.storageMoveDescription")}>
      {body}
    </Panel>
  );
}
