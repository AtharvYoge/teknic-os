import { useEffect, useState } from "react";
import { Link } from "react-router";
import { useTranslation } from "react-i18next";
import { useServices } from "@/app/app-context";
import { useFormat } from "@/app/use-format";
import { Button } from "@/components/ui/Button";
import { PageHeader } from "@/components/ui/PageHeader";
import { Panel } from "@/components/ui/Panel";
import {
  emptySession,
  runTurn,
  tauriAiProvider,
  type AIProvider,
  type CopilotSession,
  type PreviewCard,
} from "@/core/copilot";
import { useOptionalSession } from "@/app/session-context";
import { createCopilotGateway } from "../application/gateway";
import { readinessKey } from "./AiSettingsPanel";
import { useAiStatus } from "./ai-status";

/** Why Teknic AI cannot answer, and what to do. The rest of TEKNIC OS works without it. */
function AiStatusNotice() {
  const { t } = useTranslation();
  const status = useAiStatus();
  const session = useOptionalSession();
  if (status.readiness === "ready" || status.readiness === "loading") return null;
  const owner = !session || session.user.role === "OWNER";
  return (
    <div role="status" className="rounded border border-amber-200 bg-amber-50 p-3 text-[13px] text-amber-900">
      <p className="font-medium">{t(readinessKey(status.readiness))}</p>
      <p className="mt-1">{t("copilot.notConfigured")}</p>
      {owner ? (
        status.readiness !== "desktopOnly" && (
          <Link className="mt-2 inline-block underline" to="/settings#ai-settings">
            {t("copilot.status.configure")}
          </Link>
        )
      ) : (
        <p className="mt-1">{t("copilot.status.askOwner")}</p>
      )}
    </div>
  );
}

function PriceNote({ preview }: { preview: PreviewCard }) {
  const { t } = useTranslation();
  const format = useFormat();
  const overridden = preview.lines.find(
    (line) => line.approvedPricePaise !== null && line.unitPricePaise !== line.approvedPricePaise,
  );
  if (overridden && overridden.approvedPricePaise !== null) {
    return (
      <p>
        {t("copilot.priceOverride", {
          price: format.money(overridden.unitPricePaise),
          approved: format.money(overridden.approvedPricePaise),
        })}
      </p>
    );
  }
  if (preview.priceNoteKey === "copilot.priceSource") return <p>{t("copilot.priceSource")}</p>;
  return null;
}

function PreviewSummary({ preview }: { preview: PreviewCard }) {
  const { t } = useTranslation();
  const format = useFormat();
  return (
    <Panel title={t("copilot.previewReady")}>
      <div className="space-y-2 text-[13px] text-zinc-800">
        <p>
          {preview.customerName ?? "—"} · {t(`documents.statuses.${preview.status}`)}
          {preview.displayNumber ? ` · ${preview.displayNumber}` : ""}
        </p>
        <ul>
          {preview.lines.map((line) => (
            <li key={`${line.name}-${String(line.quantityMilli)}`}>
              {line.name} × {format.quantity(line.quantityMilli)} · {format.money(line.unitPricePaise)} · {format.percent(line.gstRateBp)}
            </li>
          ))}
        </ul>
        <PriceNote preview={preview} />
        {preview.lines.length > 0 && <p>{t("copilot.gstSource")}</p>}
        {preview.totals && (
          <p>
            {t("documents.summary.grandTotal")} {format.money(preview.totals.grandTotalPaise)}
          </p>
        )}
        {preview.status === "DRAFT" && <p>{t("copilot.draftNoReserve")}</p>}
      </div>
    </Panel>
  );
}

/** Natural-language desk for the existing document services. The rest of TEKNIC OS does not call it. */
export function CopilotPage({ provider }: { provider?: AIProvider }) {
  const { t, i18n } = useTranslation();
  const services = useServices();
  const language = i18n.resolvedLanguage === "mr" ? "mr" : "en";
  const [session, setSession] = useState<CopilotSession>(() => emptySession(language));
  const [before, setBefore] = useState<CopilotSession>(() => emptySession(language));
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [remote, setRemote] = useState<AIProvider | null>(null);
  const active = provider ?? remote;

  useEffect(() => {
    if (provider) return undefined;
    let live = true;
    void services.settings.get("ai.baseUrl").then(async (baseUrl) => {
      const model = await services.settings.get("ai.model");
      if (live) setRemote(tauriAiProvider({ baseUrl, model }));
    }).catch(() => undefined);
    return () => {
      live = false;
    };
  }, [provider, services.settings]);

  async function submit(value: string, base = session) {
    const trimmed = value.trim();
    if (!active || trimmed === "" || busy) return;
    setBusy(true);
    setBefore(base);
    setText("");
    try {
      const next = await runTurn({ ...base, language }, trimmed, { gateway: createCopilotGateway(services), provider: active });
      setSession(next);
    } finally {
      setBusy(false);
    }
  }

  const turns = session.messages.filter((message) => message.role === "user" || (message.role === "assistant" && message.content !== ""));
  const sources = session.messages.flatMap((message) => {
    if (message.role !== "tool") return [];
    try {
      const parsed: unknown = JSON.parse(message.content);
      const rows = Array.isArray(parsed) ? parsed : [parsed];
      return rows.flatMap((row) => {
        if (!row || typeof row !== "object") return [];
        const hit = row as { documentId?: unknown; citation?: unknown; authoritative?: unknown };
        if (typeof hit.documentId !== "string" || hit.authoritative !== false) return [];
        return [{ id: hit.documentId, citation: typeof hit.citation === "string" ? hit.citation : hit.documentId }];
      });
    } catch {
      return [];
    }
  });

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4">
      <PageHeader
        title={t("copilot.title")}
        subtitle={t("copilot.subtitle")}
        actions={
          <Button
            onClick={() => {
              const fresh = emptySession(language);
              setSession(fresh);
              setBefore(fresh);
            }}
          >
            {t("copilot.clear")}
          </Button>
        }
      />

      {!provider && <AiStatusNotice />}

      <div className="space-y-3" aria-live="polite">
        {turns.map((message, index) => (
          <p key={`${message.role}-${String(index)}`} className={message.role === "user" ? "text-[13px] text-zinc-900" : "text-[13px] text-zinc-700"}>
            {message.content}
          </p>
        ))}
        {session.activities.map((item) => (
          <p key={item.id} className="text-[13px] text-zinc-500">
            {item.done ? "✓ " : ""}
            {t(item.done ? (`copilot.activityDone.${item.labelKey.slice("copilot.activity.".length)}` as "copilot.activityDone.search_customers") : (item.labelKey as "copilot.activity.search_customers"))}
          </p>
        ))}
        {sources.map((source) => (
          <p key={source.id} className="text-[13px]">
            <Link className="underline" to={`/vault/${source.id}`}>
              {t("historical.openSource")}
            </Link>
            {source.citation ? ` · ${source.citation}` : ""}
          </p>
        ))}
        {busy && <p className="text-[13px] text-zinc-500">{t("copilot.thinking")}</p>}
        {session.question && (
          <Panel title={t(session.question.messageKey)}>
            <div className="flex flex-col gap-2">
              {session.question.matches.map((match) => (
                <Button
              key={match.id}
              onClick={() => {
                void submit(match.name);
              }}
            >
                  {match.name}
                  {match.detail ? ` — ${match.detail}` : ""}
                </Button>
              ))}
            </div>
          </Panel>
        )}
        {session.preview && <PreviewSummary preview={session.preview} />}
        {session.confirmation && (
          <Panel title={t(session.confirmation.titleKey)}>
            {session.confirmation.preview && <PreviewSummary preview={session.confirmation.preview} />}
            <div className="mt-3 flex gap-2">
              <Button
                variant="primary"
                disabled={busy}
                onClick={() => {
                  void submit(language === "mr" ? "हो" : "Yes, finalize it.");
                }}
              >
                {t("copilot.confirmYes")}
              </Button>
              <Button
                disabled={busy}
                onClick={() => {
                  void submit(language === "mr" ? "नाही" : "no");
                }}
              >
                {t("copilot.confirmNo")}
              </Button>
            </div>
          </Panel>
        )}
        {session.error && (
          <p className="text-[13px] text-red-700">
            {t(session.error.messageKey as "copilot.providerFailed", session.error.params)}{" "}
            <button
              type="button"
              className="underline"
              onClick={() => {
                const last = [...session.messages].reverse().find((message) => message.role === "user");
                if (last?.role === "user") {
                  void submit(last.content, before);
                }
              }}
            >
              {t("copilot.retry")}
            </button>
          </p>
        )}
      </div>

      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void submit(text);
        }}
      >
        <label className="sr-only" htmlFor="copilot-input">
          {t("copilot.placeholder")}
        </label>
        <input
          id="copilot-input"
          value={text}
          onChange={(event) => {
            setText(event.target.value);
          }}
          placeholder={t("copilot.placeholder")}
          className="h-9 flex-1 rounded border border-zinc-300 px-2 text-[13px]"
          disabled={busy}
        />
        <Button variant="primary" type="submit" disabled={busy || text.trim() === "" || !active}>
          {t("copilot.send")}
        </Button>
      </form>
    </div>
  );
}
