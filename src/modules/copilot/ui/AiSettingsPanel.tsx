import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useServices } from "@/app/app-context";
import { useOptionalSession } from "@/app/session-context";
import { Button } from "@/components/ui/Button";
import { Panel } from "@/components/ui/Panel";
import { AppError } from "@/core/errors";
import { aiCredentialClear, aiCredentialSet, aiFailureOf, completeAi, isTauri, type AiFailure } from "@/core/platform";
import { settingDefinition } from "@/modules/settings/domain/settings-registry";
import { useAiStatus, type AiReadiness } from "./ai-status";

export function readinessKey(readiness: AiReadiness) {
  return `copilot.status.${readiness}` as const;
}

/**
 * Provider address and model live in settings. The API key is sent once to the desktop host,
 * stored in the OS credential store, and cleared from this form. Only the owner can change them.
 */
export function AiSettingsPanel() {
  const { t } = useTranslation();
  const { settings } = useServices();
  const session = useOptionalSession();
  const canEdit = !session || session.user.role === "OWNER";
  const [version, setVersion] = useState(0);
  const status = useAiStatus(version);
  const [baseUrl, setBaseUrl] = useState("");
  const [model, setModel] = useState("");
  const [secret, setSecret] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<AiFailure | null>(null);
  const [testing, setTesting] = useState(false);

  useEffect(() => {
    let live = true;
    void Promise.all([settings.get("ai.baseUrl"), settings.get("ai.model")])
      .then(([url, chosen]) => {
        if (!live) return;
        setBaseUrl(url);
        setModel(chosen);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [settings]);

  function done(message: string) {
    setFailure(null);
    setNotice(message);
    setVersion((value) => value + 1);
  }

  function failed(cause: unknown) {
    setNotice(null);
    setFailure(aiFailureOf(cause));
  }

  async function saveSettings() {
    try {
      await settings.set("ai.baseUrl", settingDefinition("ai.baseUrl").schema.parse(baseUrl));
      await settings.set("ai.model", settingDefinition("ai.model").schema.parse(model));
      done(t("copilot.settings.saved"));
    } catch (cause) {
      failed(cause instanceof AppError && cause.code === "NOT_AUTHORIZED" ? new Error("forbidden") : cause);
    }
  }

  async function saveKey() {
    try {
      await aiCredentialSet(secret);
      setSecret("");
      done(t("copilot.settings.configured"));
    } catch (cause) {
      setSecret("");
      failed(cause);
    }
  }

  async function clearKey() {
    try {
      await aiCredentialClear();
      done(t("copilot.settings.missing"));
    } catch (cause) {
      failed(cause);
    }
  }

  async function testConnection() {
    setTesting(true);
    try {
      await completeAi({ baseUrl: status.baseUrl, model: status.model, system: "Reply with OK.", messages: [{ role: "user", content: "OK?" }], tools: [] });
      done(t("copilot.settings.testOk"));
    } catch (cause) {
      failed(cause);
    } finally {
      setTesting(false);
    }
  }

  return (
    <Panel title={t("copilot.settings.title")} description={t("copilot.settings.description")}>
      <div className="space-y-3" id="ai-settings">
        <dl className="grid grid-cols-[10rem_1fr] gap-x-4 gap-y-1 text-[13px]">
          <dt className="text-zinc-500">{t("copilot.settings.state")}</dt>
          <dd className={status.readiness === "ready" ? "text-emerald-700" : "text-amber-800"}>{t(readinessKey(status.readiness))}</dd>
          <dt className="text-zinc-500">{t("copilot.settings.provider")}</dt>
          <dd className="text-zinc-900">{status.providerHost || "—"}</dd>
          <dt className="text-zinc-500">{t("copilot.settings.model")}</dt>
          <dd className="text-zinc-900">{status.model || "—"}</dd>
        </dl>

        {!canEdit ? (
          <p className="text-[13px] text-zinc-600">{t("copilot.settings.ownerOnly")}</p>
        ) : (
          <>
            <label className="block text-[13px] text-zinc-700">
              {t("copilot.settings.baseUrl")}
              <input
                value={baseUrl}
                placeholder="https://api.openai.com/v1"
                onChange={(event) => {
                  setBaseUrl(event.target.value);
                }}
                className="mt-1 h-8 w-full rounded border border-zinc-300 px-2"
                autoComplete="off"
              />
            </label>
            <label className="block text-[13px] text-zinc-700">
              {t("copilot.settings.model")}
              <input
                value={model}
                onChange={(event) => {
                  setModel(event.target.value);
                }}
                className="mt-1 h-8 w-full rounded border border-zinc-300 px-2"
                autoComplete="off"
              />
            </label>
            <p className="text-[12px] text-zinc-500">{t("copilot.settings.addressHelp")}</p>
            <Button
              variant="primary"
              onClick={() => {
                void saveSettings();
              }}
            >
              {t("copilot.settings.save")}
            </Button>
            {isTauri() ? (
              <div className="space-y-2 border-t border-zinc-100 pt-3">
                <label className="block text-[13px] text-zinc-700">
                  {t("copilot.settings.key")}
                  <input
                    type="password"
                    value={secret}
                    onChange={(event) => {
                      setSecret(event.target.value);
                    }}
                    className="mt-1 h-8 w-full rounded border border-zinc-300 px-2"
                    autoComplete="new-password"
                  />
                </label>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="primary"
                    disabled={secret.trim() === ""}
                    onClick={() => {
                      void saveKey();
                    }}
                  >
                    {t("copilot.settings.saveKey")}
                  </Button>
                  <Button
                    onClick={() => {
                      void clearKey();
                    }}
                  >
                    {t("copilot.settings.clearKey")}
                  </Button>
                  <Button
                    disabled={status.readiness !== "ready" || testing}
                    onClick={() => {
                      void testConnection();
                    }}
                  >
                    {testing ? t("copilot.thinking") : t("copilot.settings.test")}
                  </Button>
                </div>
              </div>
            ) : (
              <p className="text-[13px] text-zinc-500">{t("copilot.settings.desktopOnly")}</p>
            )}
          </>
        )}
        {notice && <p className="text-[13px] text-zinc-700">{notice}</p>}
        {failure && <p className="text-[13px] text-red-700">{t(`copilot.failure.${failure}`)}</p>}
      </div>
    </Panel>
  );
}
