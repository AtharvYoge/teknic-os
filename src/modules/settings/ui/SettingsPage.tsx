import { useTranslation } from "react-i18next";
import { useRuntime } from "@/app/app-context";
import { useFormat } from "@/app/use-format";
import { useLanguage } from "@/app/use-language";
import { PageHeader } from "@/components/ui/PageHeader";
import { Panel } from "@/components/ui/Panel";
import { LANGUAGE_NATIVE_NAMES, SUPPORTED_LANGUAGES } from "@/i18n";
import { NumberingPanel } from "@/modules/documents/ui/NumberingPanel";
import { AiSettingsPanel } from "@/modules/copilot/ui/AiSettingsPanel";
import { StorageMovePanel } from "./StorageMovePanel";

function Field({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="grid grid-cols-[12rem_1fr] gap-4 border-b border-zinc-100 py-2 last:border-0">
      <dt className="text-zinc-500">{label}</dt>
      <dd className={`min-w-0 break-all text-zinc-900 ${mono ? "font-mono text-xs leading-5" : ""}`}>{value}</dd>
    </div>
  );
}

export function SettingsPage() {
  const { t } = useTranslation();
  const { language, setLanguage } = useLanguage();
  const { paths, appVersion, schemaVersion } = useRuntime();
  const format = useFormat();

  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <PageHeader title={t("settings.title")} subtitle={t("settings.subtitle")} />

      <Panel title={t("settings.languageTitle")} description={t("settings.languageDescription")}>
        <fieldset className="flex gap-2">
          <legend className="sr-only">{t("settings.languageTitle")}</legend>
          {SUPPORTED_LANGUAGES.map((option) => (
            <label
              key={option}
              lang={option}
              className={`flex h-9 cursor-pointer items-center gap-2 rounded border px-3 ${
                language === option ? "border-brand-500 bg-brand-50 text-brand-700" : "border-zinc-300 hover:bg-zinc-50"
              }`}
            >
              <input
                type="radio"
                name="ui-language"
                value={option}
                checked={language === option}
                onChange={() => void setLanguage(option)}
                className="accent-brand-600"
              />
              {LANGUAGE_NATIVE_NAMES[option]}
            </label>
          ))}
        </fieldset>
      </Panel>

      <NumberingPanel />

      <AiSettingsPanel />

      <Panel title={t("settings.storageTitle")} description={t("settings.storageDescription")}>
        <dl>
          <Field label={t("settings.storageRoot")} value={paths.root} mono />
          <Field label={t("settings.storageRootSource")} value={t(`settings.storageRootSources.${paths.rootSource}`)} />
          <Field label={t("settings.storageDatabase")} value={paths.databaseFile} mono />
          <Field label={t("settings.storageDocuments")} value={paths.documents} mono />
          <Field label={t("settings.storageOriginals")} value={paths.originals} mono />
          <Field label={t("settings.storageGenerated")} value={paths.generated} mono />
          <Field label={t("settings.storageBackups")} value={paths.backups} mono />
          <Field label={t("settings.storageLogs")} value={paths.logs} mono />
        </dl>
      </Panel>

      <StorageMovePanel />

      <Panel title={t("settings.systemTitle")}>
        <dl>
          <Field label={t("settings.appVersion")} value={appVersion} />
          <Field label={t("settings.schemaVersion")} value={format.number(schemaVersion)} />
          <Field label={t("settings.databaseStatus")} value={t("settings.databaseHealthy")} />
        </dl>
      </Panel>
    </div>
  );
}
