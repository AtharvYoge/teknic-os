import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate } from "react-router";
import { cityPincode } from "../domain/pdf-payload";
import { FileDown, FolderOpen } from "lucide-react";
import { useServices } from "@/app/app-context";
import { useIsOwner } from "@/app/session-context";
import { useFormat } from "@/app/use-format";
import { Button } from "@/components/ui/Button";
import { PageHeader } from "@/components/ui/PageHeader";
import { Panel } from "@/components/ui/Panel";
import { toAppError, type AppError } from "@/core/errors";
import { formatQuantity } from "@/core/format";
import { parseQuantityMilli } from "@/core/money";
import { logger } from "@/core/logging";
import { LANGUAGE_NATIVE_NAMES, SUPPORTED_LANGUAGES, asLanguage, companyStateName, type Language } from "@/i18n";
import type { RenderedPdf } from "../application/pdf";
import { TrashFilesError } from "../application/trash-files";
import type { CommercialDocument, ConvertibleLine } from "../domain/model";
import { CONVERSION_TARGET } from "../domain/numbering";
import { DocumentValidationError, type FieldError } from "../domain/validation";
import type { DocumentNotice } from "./DocumentPage";
import { Field, StatusBadge, TotalsTable, controlClass, errorsByPath, linkButtonClass, textareaClass, unitText, validationMessage } from "./shared";

interface AddressView {
  line1: string | null;
  line2: string | null;
  line3: string | null;
  city: string | null;
  state: string;
  stateCode: string | null;
  pincode: string | null;
}

function Address({ address }: { address: AddressView | null }) {
  if (!address) return null;
  const street = [address.line1, address.line2, address.line3].filter(Boolean).join(", ");
  return (
    <p className="text-zinc-700">
      {street !== "" && (
        <>
          {street}
          <br />
        </>
      )}
      {[cityPincode(address.city, address.pincode), `${address.state}${address.stateCode ? ` (${address.stateCode})` : ""}`].filter((part) => part !== "").join(", ")}
    </p>
  );
}

/**
 * A finalized or cancelled document, shown from its stored version only: issuer and customer
 * snapshots, stored lines and stored totals. Nothing here reads the live masters or recalculates.
 */
export function DocumentView({
  document,
  notice,
  onChange,
}: {
  document: CommercialDocument;
  notice: DocumentNotice;
  onChange: (document: CommercialDocument) => void;
}) {
  const { t, i18n } = useTranslation();
  const format = useFormat();
  const navigate = useNavigate();
  const { documents } = useServices();
  const language = asLanguage(i18n.resolvedLanguage);
  const formId = useId();
  const isOwner = useIsOwner();
  const version = document.version;
  const buyer = version.customerSnapshot;
  const issuer = version.issuerSnapshot;
  const target = document.status === "FINALIZED" ? CONVERSION_TARGET[document.type] : null;

  const [pdfLanguage, setPdfLanguage] = useState<Language>(language);
  const [pdf, setPdf] = useState<RenderedPdf | null>(null);
  const [autoPdfFailed, setAutoPdfFailed] = useState(false);
  const autoExport = useRef(notice === "finalized");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<AppError | null>(null);
  const [fieldErrors, setFieldErrors] = useState<readonly FieldError[]>([]);
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState("");
  const [converting, setConverting] = useState(false);
  const [trashing, setTrashing] = useState(false);
  const [filesLeft, setFilesLeft] = useState(false);
  const [convertible, setConvertible] = useState<readonly ConvertibleLine[]>([]);
  const [quantities, setQuantities] = useState<Readonly<Record<string, string>>>({});

  useEffect(() => {
    if (!converting) return;
    let active = true;
    void documents.convertibleLines(document.id).then(
      (lines) => {
        if (!active) return;
        setConvertible(lines);
        setQuantities(Object.fromEntries(lines.map((item) => [item.line.id, formatQuantity(item.remainingMilli).replace(/,/g, "")])));
      },
      (cause: unknown) => {
        if (active) setError(toAppError(cause));
      },
    );
    return () => {
      active = false;
    };
  }, [converting, documents, document.id]);

  const errors = errorsByPath(fieldErrors);
  const run = async (label: string, action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setFieldErrors([]);
    try {
      await action();
    } catch (cause) {
      if (cause instanceof DocumentValidationError) setFieldErrors(cause.fields);
      else {
        const appError = toAppError(cause);
        setError(appError);
        logger.error(label, { code: appError.code, detail: appError.detail });
      }
    } finally {
      setBusy(false);
    }
  };

  const generate = () =>
    run("PDF generation failed", async () => {
      setAutoPdfFailed(false);
      const rendered = await documents.generatePdf(document.id, pdfLanguage);
      if (rendered.exportError) logger.warn("Customer folder copy failed", { detail: rendered.exportError });
      setPdf(rendered);
    });

  // A newly finalized document is saved as a PDF straight away, in the screen language, and copied
  // into its customer's folder. A failure leaves the finalized document as it is.
  useEffect(() => {
    if (!autoExport.current) return;
    autoExport.current = false;
    void documents.generatePdf(document.id, language).then(
      (rendered) => {
        if (rendered.exportError) logger.warn("Customer folder copy failed", { detail: rendered.exportError });
        setPdf(rendered);
      },
      (cause: unknown) => {
        const appError = toAppError(cause);
        logger.warn("Automatic PDF after finalization failed", { code: appError.code, detail: appError.detail });
        setAutoPdfFailed(true);
      },
    );
  }, [documents, document.id, language]);

  const cancel = () =>
    run("Document cancellation failed", async () => {
      onChange(await documents.cancel(document.id, reason));
      setCancelling(false);
    });

  // Moving to Trash removes the PDFs; restoring writes them again. When that file step fails the
  // record change still stands: the screen shows it, with the error.
  const moveToTrash = () =>
    run("Document Trash change failed", async () => {
      try {
        onChange(await documents.moveToTrash(document.id));
        setFilesLeft(false);
      } catch (cause) {
        if (cause instanceof TrashFilesError && cause.document) {
          onChange(cause.document);
          setFilesLeft(true);
        }
        throw cause;
      } finally {
        setTrashing(false);
      }
    });

  const retryFiles = () =>
    run("Removing document files failed", async () => {
      await documents.removeTrashedFiles(document.id);
      setFilesLeft(false);
    });

  const convert = () =>
    run("Document conversion failed", async () => {
      const chosen = convertible
        .map((item, row) => ({ item, row, text: (quantities[item.line.id] ?? "").trim() }))
        .filter(({ text }) => text !== "" && text !== "0");
      const selections = chosen.map(({ item, text }) => {
        let quantityMilli = -1;
        try {
          quantityMilli = parseQuantityMilli(text);
        } catch {
          // Sent as -1 so the service reports the row as an invalid quantity.
        }
        return { sourceLineId: item.line.id, quantityMilli };
      });
      try {
        const created = await documents.convert(document.id, selections);
        await navigate(`/documents/${created.id}`);
      } catch (cause) {
        if (!(cause instanceof DocumentValidationError)) throw cause;
        throw new DocumentValidationError(
          cause.fields.map((field) => {
            const match = /^conversion\.(\d+)$/.exec(field.path);
            const row = match ? chosen[Number(match[1])]?.row : undefined;
            return row === undefined ? field : { ...field, path: `conversion.${String(row)}` };
          }),
        );
      }
    });

  const title = document.displayNumber ?? t("documents.draftNumber");

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        title={`${t(`documents.types.${document.type}`)} ${title}`}
        subtitle={
          version.finalizedAt ? t("documents.finalizedOn", { date: format.dateTime(version.finalizedAt) }) : undefined
        }
        actions={
          <Link to="/documents" className={linkButtonClass}>
            {t("documents.actions.back")}
          </Link>
        }
      />

      <div className="flex flex-col gap-4">
        {notice === "finalized" && document.displayNumber && (
          <p role="status" className="text-brand-700">
            {t("documents.finalized", { number: document.displayNumber })}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <StatusBadge status={document.status} />
          <span className="text-zinc-700">{t("documents.status", { status: t(`documents.statuses.${document.status}`) })}</span>
          {document.cancellationReason && (
            <span className="text-red-700">{t("documents.cancelledBecause", { reason: document.cancellationReason })}</span>
          )}
        </div>
        {document.trashedAt !== null && (
          <div role="status" className="flex flex-wrap items-center gap-3 rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-amber-950">
            <p className="grow">{t("documents.trashedBanner", { date: format.dateTime(document.trashedAt) })}</p>
            {isOwner && filesLeft && (
              <Button
                disabled={busy}
                onClick={() => {
                  void retryFiles();
                }}
              >
                {t("documents.actions.retryFiles")}
              </Button>
            )}
            {isOwner && (
              <Button
                disabled={busy}
                onClick={() => {
                  // Restoring needs a number chosen by the owner; the Trash page asks for it.
                  void navigate("/trash");
                }}
              >
                {t("documents.actions.restore")}
              </Button>
            )}
          </div>
        )}
        {error && (
          <p role="alert" className="text-red-700">
            {t(error.messageKey, error.params)}
          </p>
        )}
        {fieldErrors.length > 0 && (
          <div role="alert" className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-red-800">
            {fieldErrors.map((field) => (
              <p key={`${field.path}-${field.code}`}>{validationMessage(t, field.code)}</p>
            ))}
          </div>
        )}

        {(document.sources.length > 0 || document.targets.length > 0) && (
          <Panel title={t("documents.sections.related")}>
            <ul className="flex flex-col gap-1">
              {document.sources.map((related) => (
                <li key={related.id}>
                  <Link to={`/documents/${related.id}`} className="text-brand-700">
                    {t("documents.convertedFrom", { number: related.displayNumber ?? t("documents.draftNumber") })}
                  </Link>
                </li>
              ))}
              {document.targets.map((related) => (
                <li key={related.id}>
                  <Link to={`/documents/${related.id}`} className="text-brand-700">
                    {t("documents.convertedTo", { number: related.displayNumber ?? t("documents.draftNumber") })}
                  </Link>{" "}
                  <StatusBadge status={related.status} />
                </li>
              ))}
            </ul>
          </Panel>
        )}

        <Panel title={t("documents.sections.customer")}>
          <div className="grid gap-4 sm:grid-cols-3">
            <div>
              <p className="font-medium text-zinc-900">{buyer?.name ?? version.customerName}</p>
              {buyer?.gstin && <p className="font-mono text-zinc-600">{t("documents.fields.customerGstin", { gstin: buyer.gstin })}</p>}
              <Address address={buyer?.billingAddress ?? null} />
            </div>
            <div>
              <Address address={buyer ? (buyer.shippingSameAsBilling ? buyer.billingAddress : buyer.shippingAddress) : null} />
            </div>
            <dl className="text-zinc-700">
              <div>
                <dt className="inline text-zinc-500">{t("documents.fields.documentDate")}: </dt>
                <dd className="inline">{format.date(version.documentDate)}</dd>
              </div>
              {version.validUntil && (
                <div>
                  <dt className="inline text-zinc-500">{t("documents.fields.validUntil")}: </dt>
                  <dd className="inline">{format.date(version.validUntil)}</dd>
                </div>
              )}
              {version.dueDate && (
                <div>
                  <dt className="inline text-zinc-500">{t("documents.fields.dueDate")}: </dt>
                  <dd className="inline">{format.date(version.dueDate)}</dd>
                </div>
              )}
              {version.customerReference && (
                <div>
                  <dt className="inline text-zinc-500">{t("documents.fields.customerReference")}: </dt>
                  <dd className="inline">{version.customerReference}</dd>
                </div>
              )}
              {version.placeOfSupplyStateCode && (
                <div>
                  <dt className="inline text-zinc-500">{t("documents.fields.placeOfSupply")}: </dt>
                  <dd className="inline">
                    {companyStateName(language, version.placeOfSupplyStateCode)} ({version.placeOfSupplyStateCode})
                  </dd>
                </div>
              )}
              {issuer && <div className="mt-2 text-zinc-500">{issuer.legalName}</div>}
            </dl>
          </div>
        </Panel>

        <Panel title={t("documents.sections.items")}>
          <table className="w-full text-left text-[13px]">
            <thead className="text-zinc-500">
              <tr>
                <th className="py-1 font-medium">{t("documents.fields.product")}</th>
                <th className="py-1 font-medium">{t("documents.fields.hsn")}</th>
                <th className="py-1 text-right font-medium">{t("documents.fields.quantity")}</th>
                <th className="py-1 text-right font-medium">{t("documents.fields.unitPrice")}</th>
                <th className="py-1 text-right font-medium">{t("documents.fields.discountKind")}</th>
                <th className="py-1 text-right font-medium">{t("documents.fields.gstRate")}</th>
                <th className="py-1 text-right font-medium">{t("documents.fields.lineTaxable")}</th>
                <th className="py-1 text-right font-medium">{t("documents.fields.lineTotal")}</th>
              </tr>
            </thead>
            <tbody>
              {version.lines.map((line) => (
                <tr key={line.id} className="border-t border-zinc-100">
                  <td className="py-2 text-zinc-900">{line.productName}</td>
                  <td className="py-2 font-mono text-zinc-600">{line.hsnSac ?? t("documents.noValue")}</td>
                  <td className="py-2 text-right tabular-nums">
                    {format.quantity(line.quantityMilli)} {unitText(language, line.unit)}
                  </td>
                  <td className="py-2 text-right tabular-nums">{format.money(line.unitPricePaise)}</td>
                  <td className="py-2 text-right tabular-nums">
                    {line.amounts && line.amounts.discountPaise > 0 ? format.money(line.amounts.discountPaise) : t("documents.noValue")}
                  </td>
                  <td className="py-2 text-right">{format.percent(line.gstRateBp)}</td>
                  <td className="py-2 text-right tabular-nums">{line.amounts ? format.money(line.amounts.taxablePaise) : ""}</td>
                  <td className="py-2 text-right tabular-nums text-zinc-900">{line.amounts ? format.money(line.amounts.lineTotalPaise) : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>

        {version.advances.length > 0 && (
          <Panel title={t("documents.sections.advances")}>
            <ul className="flex flex-col gap-1">
              {version.advances.map((advance) => (
                <li key={advance.id} className="flex justify-between gap-4">
                  <span>
                    {format.date(advance.receivedOn)} {advance.reference && <span className="text-zinc-500">· {advance.reference}</span>}
                  </span>
                  <span className="tabular-nums">{format.money(advance.amountPaise)}</span>
                </li>
              ))}
            </ul>
          </Panel>
        )}

        {version.totals && (
          <Panel title={t("documents.sections.summary")}>
            <TotalsTable totals={version.totals} taxType={version.taxType} />
          </Panel>
        )}

        {(version.terms || version.notes || version.declaration || version.jurisdiction) && (
          <Panel title={t("documents.sections.terms")}>
            <dl className="flex flex-col gap-2">
              {version.terms && (
                <div>
                  <dt className="font-medium">{t("documents.fields.terms")}</dt>
                  <dd className="whitespace-pre-line text-zinc-700">{version.terms}</dd>
                </div>
              )}
              {version.declaration && (
                <div>
                  <dt className="font-medium">{t("documents.fields.declaration")}</dt>
                  <dd className="whitespace-pre-line text-zinc-700">{version.declaration}</dd>
                </div>
              )}
              {version.notes && (
                <div>
                  <dt className="font-medium">{t("documents.fields.notes")}</dt>
                  <dd className="whitespace-pre-line text-zinc-700">{version.notes}</dd>
                </div>
              )}
              {version.jurisdiction && (
                <div>
                  <dt className="font-medium">{t("documents.fields.jurisdiction")}</dt>
                  <dd className="text-zinc-700">{version.jurisdiction}</dd>
                </div>
              )}
            </dl>
          </Panel>
        )}

        <Panel title={t("documents.sections.pdf")}>
          <div className="flex flex-wrap items-end gap-3">
            <Field id={`${formId}-pdf-lang`} label={t("documents.fields.pdfLanguage")}>
              <select
                id={`${formId}-pdf-lang`}
                value={pdfLanguage}
                onChange={(event) => {
                  setPdfLanguage(asLanguage(event.target.value));
                }}
                className={controlClass(false)}
              >
                {SUPPORTED_LANGUAGES.map((option) => (
                  <option key={option} value={option}>
                    {LANGUAGE_NATIVE_NAMES[option]}
                  </option>
                ))}
              </select>
            </Field>
            <Button
              variant="primary"
              disabled={busy}
              onClick={() => {
                void generate();
              }}
            >
              <FileDown className="size-4" aria-hidden />
              {t("documents.actions.generatePdf")}
            </Button>
            {pdf && (
              <Button
                onClick={() => {
                  void run("Opening PDF failed", () => documents.openPdf(pdf.path));
                }}
              >
                {t("documents.actions.openPdf")}
              </Button>
            )}
            {document.customerId && (
              <Button
                onClick={() => {
                  const customerId = document.customerId;
                  if (customerId) void run("Opening customer folder failed", () => documents.openCustomerFolder(customerId));
                }}
              >
                <FolderOpen className="size-4" aria-hidden />
                {t("documents.actions.openCustomerFolder")}
              </Button>
            )}
          </div>
          <div aria-live="polite" className="mt-2 flex flex-col gap-1 break-all">
            {pdf && <p className="text-brand-700">{t("documents.pdfSaved", { path: pdf.path })}</p>}
            {pdf?.exportPath && <p className="text-brand-700">{t("documents.pdfExported", { path: pdf.exportPath })}</p>}
            {pdf?.exportError && <p className="text-amber-800">{t("documents.pdfExportFailed")}</p>}
            {autoPdfFailed && <p className="text-amber-800">{t("documents.pdfAutoFailed")}</p>}
          </div>
        </Panel>

        {target && (
          <Panel title={t("documents.sections.convert")}>
            {!converting ? (
              <Button
                onClick={() => {
                  setConverting(true);
                }}
              >
                {t("documents.actions.convertTo", { type: t(`documents.types.${target}`) })}
              </Button>
            ) : (
              <div className="flex flex-col gap-2">
                {convertible.map((item, index) => (
                  <div key={item.line.id} className="grid items-end gap-3 sm:grid-cols-[1fr_12rem]">
                    <span>
                      {item.line.productName}{" "}
                      <span className="text-zinc-500">
                        {t("documents.fields.convertRemaining", { quantity: format.quantity(item.remainingMilli) })}
                      </span>
                    </span>
                    <Field
                      id={`${formId}-convert-${item.line.id}`}
                      label={t("documents.fields.convertQuantity")}
                      error={(() => {
                        const code = errors.get(`conversion.${String(index)}`);
                        return code ? validationMessage(t, code) : undefined;
                      })()}
                    >
                      <input
                        id={`${formId}-convert-${item.line.id}`}
                        value={quantities[item.line.id] ?? ""}
                        inputMode="decimal"
                        onChange={(event) => {
                          setQuantities((current) => ({ ...current, [item.line.id]: event.target.value }));
                        }}
                        className={controlClass(false)}
                      />
                    </Field>
                  </div>
                ))}
                <div className="flex gap-2">
                  <Button
                    variant="primary"
                    disabled={busy}
                    onClick={() => {
                      void convert();
                    }}
                  >
                    {t("documents.actions.confirmConvert", { type: t(`documents.types.${target}`) })}
                  </Button>
                  <Button
                    onClick={() => {
                      setConverting(false);
                    }}
                  >
                    {t("common.cancel")}
                  </Button>
                </div>
              </div>
            )}
          </Panel>
        )}

        {document.status === "FINALIZED" && document.trashedAt === null && (
          <Panel title={t("documents.revision.revise")}>
            {document.gstFiledAt ? (
              <p className="text-zinc-700">{t("documents.revision.filed", { date: format.date(document.gstFiledAt) })}</p>
            ) : (
              <div className="flex flex-col gap-2">
                <p className="text-zinc-700">{t("documents.revision.reviseHelp")}</p>
                {document.type === "TAX_INVOICE" && (
                  <p role="note" className="text-amber-800">
                    {t("documents.revision.taxInvoiceWarning")}
                  </p>
                )}
                {document.targets.length > 0 && (
                  <p role="note" className="text-amber-800">
                    {t("documents.revision.convertedWarning")}
                  </p>
                )}
                <div className="flex flex-wrap gap-2">
                  <Button
                    disabled={busy}
                    onClick={() => {
                      void run("Starting revision failed", async () => {
                        await documents.startRevision(document.id);
                        await navigate(`/documents/${document.id}`, { replace: true });
                      });
                    }}
                  >
                    {t("documents.revision.revise")}
                  </Button>
                  {document.type === "TAX_INVOICE" && isOwner && (
                    <Button
                      variant="ghost"
                      disabled={busy}
                      onClick={() => {
                        if (!window.confirm(t("documents.revision.markFiledConfirm"))) return;
                        void run("Marking as filed failed", async () => {
                          onChange(await documents.markGstFiled(document.id));
                        });
                      }}
                    >
                      {t("documents.revision.markFiled")}
                    </Button>
                  )}
                </div>
              </div>
            )}
          </Panel>
        )}

        {document.status === "FINALIZED" && (
          <Panel title={t("documents.sections.cancel")}>
            {!cancelling ? (
              <Button
                onClick={() => {
                  setCancelling(true);
                }}
              >
                {t("documents.actions.cancelDocument")}
              </Button>
            ) : (
              <div className="flex flex-col gap-2">
                <p className="text-zinc-700">{t("documents.actions.cancelHelp")}</p>
                <Field
                  id={`${formId}-reason`}
                  label={t("documents.fields.cancellationReason")}
                  error={(() => {
                    const code = errors.get("cancellationReason");
                    return code ? validationMessage(t, code) : undefined;
                  })()}
                >
                  <textarea
                    id={`${formId}-reason`}
                    value={reason}
                    onChange={(event) => {
                      setReason(event.target.value);
                    }}
                    className={textareaClass}
                  />
                </Field>
                <div className="flex gap-2">
                  <Button
                    variant="primary"
                    disabled={busy}
                    onClick={() => {
                      void cancel();
                    }}
                  >
                    {t("documents.actions.confirmCancel")}
                  </Button>
                  <Button
                    onClick={() => {
                      setCancelling(false);
                    }}
                  >
                    {t("common.cancel")}
                  </Button>
                </div>
              </div>
            )}
          </Panel>
        )}

        {isOwner && document.trashedAt === null && (
          <Panel title={t("trash.title")}>
            {!trashing ? (
              <Button
                onClick={() => {
                  setTrashing(true);
                }}
              >
                {t("documents.actions.moveToTrash")}
              </Button>
            ) : (
              <div role="alertdialog" aria-label={t("documents.actions.moveToTrash")} className="flex flex-col gap-2">
                <p className="text-zinc-700">{t("documents.actions.trashHelp", { number: title })}</p>
                <div className="flex gap-2">
                  <Button
                    variant="primary"
                    disabled={busy}
                    onClick={() => {
                      void moveToTrash();
                    }}
                  >
                    {t("documents.actions.confirmTrash")}
                  </Button>
                  <Button
                    onClick={() => {
                      setTrashing(false);
                    }}
                  >
                    {t("common.cancel")}
                  </Button>
                </div>
              </div>
            )}
          </Panel>
        )}
      </div>
    </div>
  );
}
