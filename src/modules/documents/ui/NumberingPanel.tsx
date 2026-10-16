import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { useServices } from "@/app/app-context";
import { Button } from "@/components/ui/Button";
import { Panel } from "@/components/ui/Panel";
import { toAppError, type AppError } from "@/core/errors";
import type { NumberingRow } from "../application/numbering";
import type { DocumentType } from "../domain/model";
import { DocumentValidationError, type FieldError } from "../domain/validation";
import { controlClass, errorsByPath, validationMessage } from "./shared";

interface Draft {
  prefix: string;
  sequenceDigits: string;
  nextSequence: string;
}

/** Typed numbering per document type for the current fiscal year. Numbers are allocated only at finalization. */
export function NumberingPanel() {
  const { t } = useTranslation();
  const { documents } = useServices();
  const formId = useId();
  const [rows, setRows] = useState<readonly NumberingRow[] | null>(null);
  const [drafts, setDrafts] = useState<Readonly<Partial<Record<DocumentType, Draft>>>>({});
  const [errors, setErrors] = useState<Readonly<Partial<Record<DocumentType, readonly FieldError[]>>>>({});
  const [error, setError] = useState<AppError | null>(null);
  const [saved, setSaved] = useState<DocumentType | null>(null);

  useEffect(() => {
    let active = true;
    void documents.numbering().then(
      (loaded) => {
        if (active) setRows(loaded);
      },
      (cause: unknown) => {
        if (active) setError(toAppError(cause));
      },
    );
    return () => {
      active = false;
    };
  }, [documents]);

  const draftOf = (row: NumberingRow): Draft =>
    drafts[row.series.documentType] ?? {
      prefix: row.series.prefix,
      sequenceDigits: String(row.series.sequenceDigits),
      nextSequence: String(row.nextSequence),
    };

  const save = async (row: NumberingRow) => {
    const type = row.series.documentType;
    const draft = draftOf(row);
    setSaved(null);
    setError(null);
    try {
      const updated = await documents.updateNumbering({
        documentType: type,
        prefix: draft.prefix,
        sequenceDigits: /^\d+$/.test(draft.sequenceDigits) ? Number(draft.sequenceDigits) : Number.NaN,
        nextSequence: /^\d+$/.test(draft.nextSequence) ? Number(draft.nextSequence) : Number.NaN,
      });
      setRows((current) => current?.map((item) => (item.series.documentType === type ? updated : item)) ?? null);
      setDrafts((current) => ({ ...current, [type]: undefined }));
      setErrors((current) => ({ ...current, [type]: [] }));
      setSaved(type);
    } catch (cause) {
      if (cause instanceof DocumentValidationError) setErrors((current) => ({ ...current, [type]: cause.fields }));
      else setError(toAppError(cause));
    }
  };

  return (
    <Panel title={t("settings.numberingTitle")} description={t("settings.numberingDescription")}>
      {error && (
        <p role="alert" className="mb-2 text-red-700">
          {t(error.messageKey, error.params)}
        </p>
      )}
      {rows === null ? (
        <p className="text-zinc-500">{t("common.loading")}</p>
      ) : (
        <div className="flex flex-col gap-3">
          {rows.map((row) => {
            const type = row.series.documentType;
            const draft = draftOf(row);
            const fieldErrors = errorsByPath(errors[type] ?? []);
            const message = (path: string) => {
              const code = fieldErrors.get(path);
              return code ? validationMessage(t, code) : null;
            };
            const setDraft = (partial: Partial<Draft>) => {
              setDrafts((current) => ({ ...current, [type]: { ...draft, ...partial } }));
            };
            return (
              <div key={type} className="grid items-end gap-3 sm:grid-cols-[12rem_8rem_6rem_10rem_1fr_auto]">
                <span className="pb-1.5 font-medium text-zinc-900">{t(`documents.types.${type}`)}</span>
                <label className="text-zinc-600" htmlFor={`${formId}-${type}-prefix`}>
                  {t("settings.numberingPrefix")}
                  <input
                    id={`${formId}-${type}-prefix`}
                    value={draft.prefix}
                    onChange={(event) => {
                      setDraft({ prefix: event.target.value });
                    }}
                    className={controlClass(message("prefix") !== null)}
                  />
                </label>
                <label className="text-zinc-600" htmlFor={`${formId}-${type}-digits`}>
                  {t("settings.numberingDigits")}
                  <input
                    id={`${formId}-${type}-digits`}
                    value={draft.sequenceDigits}
                    inputMode="numeric"
                    onChange={(event) => {
                      setDraft({ sequenceDigits: event.target.value });
                    }}
                    className={controlClass(message("sequenceDigits") !== null)}
                  />
                </label>
                <label className="text-zinc-600" htmlFor={`${formId}-${type}-next`}>
                  {t("settings.numberingNext", { year: row.fiscalYear })}
                  <input
                    id={`${formId}-${type}-next`}
                    value={draft.nextSequence}
                    inputMode="numeric"
                    onChange={(event) => {
                      setDraft({ nextSequence: event.target.value });
                    }}
                    className={controlClass(message("nextSequence") !== null)}
                  />
                </label>
                <span className="pb-1.5 text-zinc-600">
                  {t("settings.numberingPreview")}: <span className="font-mono text-zinc-900">{row.nextDisplayNumber}</span>
                  <span className="ml-2 text-zinc-500">{t("settings.numberingLowest", { number: row.lowestAllowed })}</span>
                  {saved === type && <span className="ml-2 text-brand-700">{t("common.saved")}</span>}
                </span>
                <Button
                  onClick={() => {
                    void save(row);
                  }}
                >
                  {t("settings.numberingSave")}
                </Button>
                {[message("prefix"), message("sequenceDigits"), message("nextSequence")]
                  .filter((text): text is string => text !== null)
                  .map((text) => (
                    <p key={text} className="text-red-700 sm:col-span-6">
                      {text}
                    </p>
                  ))}
              </div>
            );
          })}
        </div>
      )}
    </Panel>
  );
}
