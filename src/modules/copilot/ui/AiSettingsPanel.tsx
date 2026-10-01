import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useServices } from "@/app/app-context";
import { Button } from "@/components/ui/Button";
import { Panel } from "@/components/ui/Panel";
import { aiCredentialClear, aiCredentialConfigured, aiCredentialSet, isTauri } from "@/core/platform";
import { settingDefinition } from "@/modules/settings/domain/settings-registry";

/** Provider address and model live in settings. The API key is sent once to the desktop host and then cleared from this form. */
export function AiSettingsPanel() {
  const { t } = useTranslation();
  const { settings } = useServices();
  const [baseUrl, setBaseUrl] = useState("");
  const [model, setModel] = useState("");
  const [secret, setSecret] = useState("");
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void settings.get("ai.baseUrl").then((value) => {
      if (live) setBaseUrl(value);
    }).catch(() => undefined);
    void settings.get("ai.model").then((value) => {
      if (live) setModel(value);
    }).catch(() => undefined);
    if (isTauri()) {
      void aiCredentialConfigured()
        .then((value) => {
          if (live) setConfigured(value);
        })
        .catch(() => {
          if (live) setConfigured(false);
        });
    }
    return () => {
      live = false;
    };
  }, [settings]);

  async function saveSettings() {
    const url = settingDefinition("ai.baseUrl").schema.parse(baseUrl);
    const chosen = settingDefinition("ai.model").schema.parse(model);
    await settings.set("ai.baseUrl", url);
    await settings.set("ai.model", chosen);
    setNotice(t("copilot.settings.saved"));
  }

  async function saveKey() {
    await aiCredentialSet(secret);
    setSecret("");
    setConfigured(true);
    setNotice(t("copilot.settings.configured"));
  }

  return (
    <Panel title={t("copilot.settings.title")} description={t("copilot.settings.description")}>
      <div className="space-y-3">
        <label className="block text-[13px] text-zinc-700">
          {t("copilot.settings.baseUrl")}
          <input
            value={baseUrl}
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
            <p className="text-[13px] text-zinc-600">{configured ? t("copilot.settings.configured") : t("copilot.settings.missing")}</p>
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
            <div className="flex gap-2">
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
                  void aiCredentialClear().then(() => {
                    setConfigured(false);
                    setSecret("");
                  });
                }}
              >
                {t("copilot.settings.clearKey")}
              </Button>
            </div>
          </div>
        ) : (
          <p className="text-[13px] text-zinc-500">{t("copilot.settings.desktopOnly")}</p>
        )}
        {notice && <p className="text-[13px] text-zinc-700">{notice}</p>}
      </div>
    </Panel>
  );
}
