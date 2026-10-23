import { useCallback, useEffect, useState } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { useServices } from "@/app/app-context";
import { Button } from "@/components/ui/Button";
import { toAppError, type AppError } from "@/core/errors";
import { logger } from "@/core/logging";
import { asLanguage, type Language } from "@/i18n";
import type { ChecklistItem, DraftPdfPreview } from "../application/draft-preview";
import { validationMessage } from "./shared";

const ZOOMS = [50, 75, 100, 125, 150, 200] as const;

function checkText(t: TFunction, item: ChecklistItem): string {
  switch (item.code) {
    case "hsnMissing":
      return t("preview.checks.hsnMissing", { line: Number(/^lines\.(\d+)\./.exec(item.path ?? "")?.[1] ?? 0) + 1 });
    case "validation":
      return t("preview.checks.validation", { field: item.path ?? "", problem: validationMessage(t, item.detail ?? "required") });
    case "customerGstinMissing":
      return t("preview.checks.customerGstinMissing");
    case "noLines":
      return t("preview.checks.noLines");
    case "textOverflow":
      return t("preview.checks.textOverflow", { element: item.path ?? "" });
    case "unknownPlaceholder":
      return t("preview.checks.unknownPlaceholder", { element: item.path ?? "" });
  }
}

/**
 * The in-app draft preview: page images rendered by Typst in the host from a rolled-back
 * finalize, watermarked DRAFT PREVIEW. Nothing is kept; the temp files are removed on close.
 */
export function DraftPreviewViewer({
  documentId,
  onBack,
  onFinalize,
}: {
  documentId: string;
  onBack: () => void;
  onFinalize: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { documents } = useServices();
  const [language, setLanguage] = useState<Language>(asLanguage(i18n.resolvedLanguage));
  const [result, setResult] = useState<{ key: string; preview: DraftPdfPreview | null; error: AppError | null } | null>(null);
  const [page, setPage] = useState(0);
  const [zoom, setZoom] = useState<(typeof ZOOMS)[number]>(100);
  const [generation, setGeneration] = useState(0);
  const requestKey = `${documentId}:${language}:${String(generation)}`;
  const current = result?.key === requestKey ? result : null;
  const preview = current?.preview ?? null;
  const error = current?.error ?? null;

  useEffect(() => {
    let active = true;
    documents.previewPdf(documentId, language).then(
      (rendered) => {
        if (!active) return;
        setResult({ key: requestKey, preview: rendered, error: null });
        setPage((at) => Math.min(at, Math.max(0, (rendered.pages?.length ?? 1) - 1)));
      },
      (cause: unknown) => {
        if (!active) return;
        const appError = toAppError(cause);
        setResult({ key: requestKey, preview: null, error: appError });
        logger.error("Draft preview failed", { code: appError.code, detail: appError.detail });
      },
    );
    return () => {
      active = false;
    };
  }, [documents, documentId, language, requestKey]);

  // Temp files go when the viewer closes (and again at the next app start).
  useEffect(
    () => () => {
      void documents.clearPreviews();
    },
    [documents],
  );

  const close = useCallback(
    (then: () => void) => {
      void documents.clearPreviews();
      then();
    },
    [documents],
  );

  const pages = preview?.pages ?? null;
  const count = pages?.length ?? 0;
  const blocking = preview?.checklist.some((item) => item.blocking) ?? false;
  const zoomIndex = ZOOMS.indexOf(zoom);

  return (
    <div role="dialog" aria-modal="true" aria-label={t("preview.title")} className="fixed inset-0 z-50 flex flex-col bg-zinc-900/80 p-4">
      <div className="flex flex-wrap items-center gap-2 rounded-t-md bg-white px-4 py-2">
        <h2 className="mr-4 font-semibold">{t("preview.title")}</h2>
        <label className="flex items-center gap-1 text-zinc-700">
          {t("preview.language")}
          <select
            value={language}
            onChange={(event) => {
              setLanguage(asLanguage(event.target.value));
            }}
            className="rounded border border-zinc-300 px-2 py-1"
          >
            <option value="en">English</option>
            <option value="mr">मराठी</option>
          </select>
        </label>
        <Button
          disabled={zoomIndex <= 0}
          aria-label={t("preview.zoomOut")}
          onClick={() => {
            setZoom(ZOOMS[Math.max(0, zoomIndex - 1)] ?? 100);
          }}
        >
          −
        </Button>
        <span className="tabular-nums text-zinc-700">{t("preview.zoom", { percent: zoom })}</span>
        <Button
          disabled={zoomIndex >= ZOOMS.length - 1}
          aria-label={t("preview.zoomIn")}
          onClick={() => {
            setZoom(ZOOMS[Math.min(ZOOMS.length - 1, zoomIndex + 1)] ?? 100);
          }}
        >
          +
        </Button>
        <Button
          disabled={page <= 0}
          onClick={() => {
            setPage(page - 1);
          }}
        >
          {t("preview.previous")}
        </Button>
        {count > 0 && <span className="text-zinc-700">{t("preview.page", { page: page + 1, count })}</span>}
        <Button
          disabled={page >= count - 1}
          onClick={() => {
            setPage(page + 1);
          }}
        >
          {t("preview.next")}
        </Button>
        <Button
          onClick={() => {
            setGeneration((value) => value + 1);
          }}
        >
          {t("preview.refresh")}
        </Button>
        <span className="ml-auto flex gap-2">
          <Button
            onClick={() => {
              close(onBack);
            }}
          >
            {t("preview.backToEdit")}
          </Button>
          <Button
            variant="primary"
            disabled={!preview || blocking}
            onClick={() => {
              close(onFinalize);
            }}
          >
            {t("preview.finalize")}
          </Button>
        </span>
      </div>
      <div className="flex min-h-0 flex-1 gap-3 rounded-b-md bg-zinc-100 p-3">
        {count > 1 && (
          <ol className="flex w-28 shrink-0 flex-col gap-2 overflow-y-auto">
            {pages?.map((src, index) => (
              <li key={src.slice(-32) + String(index)}>
                <button
                  type="button"
                  aria-label={t("preview.thumbnail", { page: index + 1 })}
                  aria-current={index === page}
                  onClick={() => {
                    setPage(index);
                  }}
                  className={`block w-full border-2 bg-white ${index === page ? "border-brand-600" : "border-transparent"}`}
                >
                  <img src={src} alt="" className="w-full" />
                </button>
              </li>
            ))}
          </ol>
        )}
        <div className="min-w-0 flex-1 overflow-auto">
          {error && (
            <p role="alert" className="text-red-700">
              {t(error.messageKey, error.params)}
            </p>
          )}
          {!preview && !error && <p className="text-zinc-600">{t("preview.rendering")}</p>}
          {preview && (
            <p className="mb-2 text-zinc-700">
              {preview.provisionalNumber ? t("preview.provisional", { number: preview.provisionalNumber }) : t("preview.noNumber")}
            </p>
          )}
          {preview && preview.designWarnings.length > 0 && (
            <div role="status" className="mb-2 rounded border border-amber-300 bg-amber-50 p-2 text-amber-900">
              <p>{preview.designWarnings.some((w) => w.code === "design_refused") ? t("preview.designFallback") : t("preview.designAdjusted")}</p>
              <p className="text-sm">{t("preview.designWarningCode", { codes: [...new Set(preview.designWarnings.map((w) => w.code))].join(", ") })}</p>
            </div>
          )}
          {preview && pages === null && <p className="text-zinc-700">{blocking ? t("preview.cannotLayOut") : t("preview.unavailable")}</p>}
          {pages?.[page] && (
            <img
              src={pages[page]}
              alt={t("preview.page", { page: page + 1, count })}
              style={{ width: `${String(zoom * 5.95)}px`, maxWidth: "none" }}
              className="mx-auto bg-white shadow"
            />
          )}
        </div>
        {preview && (
          <aside className="w-72 shrink-0 overflow-y-auto rounded bg-white p-3" aria-label={t("preview.checklistTitle")}>
            <h3 className="mb-2 font-medium">{t("preview.checklistTitle")}</h3>
            {preview.checklist.length === 0 ? (
              <p className="text-zinc-600">{t("preview.checklistClear")}</p>
            ) : (
              <ul className="flex flex-col gap-2">
                {preview.checklist.map((item, index) => (
                  <li key={`${item.code}-${String(index)}`} className={item.blocking ? "text-red-800" : "text-zinc-700"}>
                    <span className="mr-1 font-medium">{item.blocking ? t("preview.blocking") : t("preview.advisory")}:</span>
                    {checkText(t, item)}
                  </li>
                ))}
              </ul>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}
