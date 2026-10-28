import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { PageHeader } from "@/components/ui/PageHeader";
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";
import { useFormat } from "@/app/use-format";
import {
  SyncFailure,
  cancelPairing,
  getSyncStatus,
  joinPairing,
  onSyncChanged,
  resolveSyncItem,
  startPairing,
  syncNow,
  unpairDevice,
  type SyncStatus,
} from "@/core/platform/sync";

type FailureKey =
  | "sync.badCode"
  | "sync.pairingFailed"
  | "sync.versionMismatch"
  | "sync.unreachable"
  | "sync.ownerOnly"
  | "sync.unavailable";

function failureKey(cause: unknown): FailureKey {
  const code = cause instanceof SyncFailure ? cause.code : "unavailable";
  if (code === "badCode") return "sync.badCode";
  if (code === "pairingFailed") return "sync.pairingFailed";
  if (code === "versionMismatch") return "sync.versionMismatch";
  if (code === "unreachable") return "sync.unreachable";
  if (code === "forbidden") return "sync.ownerOnly";
  return "sync.unavailable";
}

const POLL_MS = 3000;

export function SyncPage() {
  const { t } = useTranslation();
  const format = useFormat();
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [address, setAddress] = useState("");
  const [code, setCode] = useState("");
  const [joined, setJoined] = useState(false);

  const refresh = useCallback(() => {
    getSyncStatus()
      .then((next) => {
        setStatus(next);
      })
      .catch((cause: unknown) => {
        setError(cause);
      });
  }, []);

  useEffect(() => {
    refresh();
    const timer = window.setInterval(refresh, POLL_MS);
    const stop = onSyncChanged(refresh);
    return () => {
      window.clearInterval(timer);
      stop();
    };
  }, [refresh]);

  function run(action: () => Promise<unknown>, after?: () => void) {
    setBusy(true);
    setError(null);
    action()
      .then(() => {
        after?.();
        setBusy(false);
        refresh();
      })
      .catch((cause: unknown) => {
        setError(cause);
        setBusy(false);
      });
  }

  const pairedResult = status?.pairingResult?.startsWith("paired:") ? status.pairingResult.slice(7) : null;

  return (
    <div>
      <PageHeader title={t("sync.title")} subtitle={t("sync.subtitle")} />
      {error !== null && <p className="mb-4 text-sm text-red-700">{t(failureKey(error))}</p>}

      <Panel title={t("sync.statusTitle")} className="mb-4">
        <div className="space-y-3 p-4 text-sm">
          {status ? (
            <dl className="grid grid-cols-[10rem_1fr] gap-y-1">
              <dt className="text-zinc-500">{t("sync.thisComputer")}</dt>
              <dd>{status.deviceName}</dd>
              <dt className="text-zinc-500">{t("sync.state")}</dt>
              <dd>{status.syncing ? t("sync.syncing") : status.lastError ? t("sync.lastFailed") : t("sync.idle")}</dd>
              <dt className="text-zinc-500">{t("sync.lastSync")}</dt>
              <dd>{status.lastSyncAt ? format.dateTime(status.lastSyncAt) : t("sync.never")}</dd>
              <dt className="text-zinc-500">{t("sync.port")}</dt>
              <dd>{status.port}</dd>
              {status.backupPath !== null && (
                <>
                  <dt className="text-zinc-500">{t("sync.backup")}</dt>
                  <dd className="break-all">{status.backupPath}</dd>
                </>
              )}
            </dl>
          ) : (
            <p className="text-zinc-500">{t("sync.loading")}</p>
          )}
          <Button variant="primary" disabled={busy || !status || status.peers.length === 0} onClick={() => { run(syncNow); }}>
            {t("sync.syncNow")}
          </Button>
        </div>
      </Panel>

      <Panel title={t("sync.devicesTitle")} description={t("sync.devicesHint")} className="mb-4">
        <div className="space-y-2 p-4 text-sm">
          {status?.peers.length === 0 && <p className="text-zinc-500">{t("sync.noDevices")}</p>}
          {status?.peers.map((peer) => (
            <div key={peer.deviceId} className="flex items-center justify-between gap-4 border-b border-zinc-100 pb-2">
              <div>
                <p className="font-medium">{peer.name}</p>
                <p className="text-xs text-zinc-500">
                  {peer.online ? t("sync.online") : t("sync.offline")}
                  {" · "}
                  {peer.lastSyncAt ? t("sync.lastSyncAt", { when: format.dateTime(peer.lastSyncAt) }) : t("sync.never")}
                </p>
                {peer.lastError !== null && <p className="text-xs text-red-700">{t("sync.deviceError")}</p>}
              </div>
              <Button
                disabled={busy}
                onClick={() => {
                  if (window.confirm(t("sync.unpairConfirm", { name: peer.name }))) run(() => unpairDevice(peer.deviceId));
                }}
              >
                {t("sync.unpair")}
              </Button>
            </div>
          ))}
        </div>
      </Panel>

      <Panel title={t("sync.pairTitle")} description={t("sync.pairHint")} className="mb-4">
        <div className="grid gap-6 p-4 text-sm md:grid-cols-2">
          <div className="space-y-2">
            <p className="font-medium">{t("sync.showCodeTitle")}</p>
            {status?.pairingCode ? (
              <>
                <p className="font-mono text-3xl tracking-widest" aria-label={t("sync.code")}>
                  {status.pairingCode}
                </p>
                <p className="text-xs text-zinc-500">
                  {t("sync.codeExpires", { seconds: status.pairingSecondsLeft ?? 0 })}
                </p>
                <Button disabled={busy} onClick={() => { run(cancelPairing); }}>
                  {t("sync.cancel")}
                </Button>
              </>
            ) : (
              <Button disabled={busy} onClick={() => { run(startPairing); }}>
                {t("sync.showCode")}
              </Button>
            )}
            {pairedResult !== null && <p className="text-emerald-700">{t("sync.pairedWith", { name: pairedResult })}</p>}
            {status?.pairingResult === "failed" && <p className="text-red-700">{t("sync.pairingFailed")}</p>}
          </div>
          <div className="space-y-2">
            <p className="font-medium">{t("sync.enterCodeTitle")}</p>
            {status && status.discovered.length > 0 && (
              <div className="space-y-1">
                <p className="text-xs text-zinc-500">{t("sync.found")}</p>
                {status.discovered.map((found) => (
                  <Button key={found.deviceId} onClick={() => { setAddress(found.address); }}>
                    {found.name}
                  </Button>
                ))}
              </div>
            )}
            <label className="block text-xs font-medium text-zinc-700">
              {t("sync.address")}
              <input
                className="mt-1 w-full rounded border border-zinc-300 px-2 py-1.5 text-sm"
                placeholder="192.168.1.20:47321"
                value={address}
                onChange={(event) => { setAddress(event.target.value); }}
              />
            </label>
            <label className="block text-xs font-medium text-zinc-700">
              {t("sync.code")}
              <input
                className="mt-1 w-full rounded border border-zinc-300 px-2 py-1.5 font-mono text-sm"
                inputMode="numeric"
                maxLength={6}
                value={code}
                onChange={(event) => { setCode(event.target.value.replace(/\D/g, "")); }}
              />
            </label>
            <Button
              variant="primary"
              disabled={busy || address.trim() === "" || code.length !== 6}
              onClick={() => {
                setJoined(false);
                run(() => joinPairing(address.trim(), code), () => { setJoined(true); setCode(""); });
              }}
            >
              {t("sync.pair")}
            </Button>
            {joined && <p className="text-emerald-700">{t("sync.joined")}</p>}
          </div>
        </div>
      </Panel>

      <Panel title={t("sync.problemsTitle")} description={t("sync.problemsHint")}>
        <div className="space-y-2 p-4 text-sm">
          {status && status.conflicts.length === 0 && status.problems.length === 0 && (
            <p className="text-zinc-500">{t("sync.noProblems")}</p>
          )}
          {status?.conflicts.map((conflict) => (
            <div key={`c${conflict.id}`} className="flex items-center justify-between gap-4">
              <p>
                <span className="mr-2 rounded bg-amber-100 px-1.5 text-xs text-amber-900">{t("sync.reviewRequired")}</span>
                {t("sync.conflict", { record: conflict.tbl, when: format.dateTime(conflict.detectedAt) })}
              </p>
              <Button disabled={busy} onClick={() => { run(() => resolveSyncItem("conflict", conflict.id)); }}>
                {t("sync.markReviewed")}
              </Button>
            </div>
          ))}
          {status?.problems.map((problem) => (
            <div key={`p${problem.id}`} className="flex items-center justify-between gap-4">
              <p>
                {problem.kind === "duplicate_number"
                  ? t("sync.duplicateNumber", { number: problem.detail })
                  : t("sync.refused", { record: problem.tbl })}
              </p>
              <Button disabled={busy} onClick={() => { run(() => resolveSyncItem("problem", problem.id)); }}>
                {t("sync.markReviewed")}
              </Button>
            </div>
          ))}
        </div>
      </Panel>
    </div>
  );
}
