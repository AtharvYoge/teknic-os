import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { DraftPreviewViewer } from "./DraftPreview";
import { Link, useNavigate } from "react-router";
import { Plus, Trash2 } from "lucide-react";
import { useServices } from "@/app/app-context";
import { useFormat } from "@/app/use-format";
import { Button } from "@/components/ui/Button";
import { PageHeader } from "@/components/ui/PageHeader";
import { Panel } from "@/components/ui/Panel";
import { toAppError, type AppError } from "@/core/errors";
import { GST_STATES } from "@/core/india";
import { SUPPORTED_GST_RATES_BP } from "@/core/money";
import { logger } from "@/core/logging";
import { asLanguage, companyStateName } from "@/i18n";
import type { Customer, CustomerListItem } from "@/modules/customers";
import type { ProductListItem } from "@/modules/products";
import type { DraftPreview } from "../application/drafts";
import { DISCOUNT_KINDS, type DiscountKind, type DocumentDraftInput, type DocumentType, type DraftLineInput } from "../domain/model";
import { DocumentValidationError, type FieldError } from "../domain/validation";
import type { DocumentNotice } from "./DocumentPage";
import { NumberCheckNotice } from "./NumberCheckNotice";
import { SpiralPanel } from "./SpiralPanel";
import { Field, TotalsTable, controlClass, errorsByPath, linkButtonClass, textareaClass, unitText, validationMessage } from "./shared";

const GENERAL_PATHS = ["issuer", "customer", "lines", "advances", "totals", "product", "placeOfSupply"];

/**
 * One editor for every document type. It edits inputs only: every amount on screen comes from
 * `documents.preview`, which runs the calculation engine. React never adds up money.
 */
export function DocumentEditor({
  type,
  documentId,
  initial,
  notice,
  revisionOf = null,
  issuedCustomerId = null,
}: {
  type: DocumentType;
  documentId: string | null;
  initial: DocumentDraftInput;
  notice: DocumentNotice;
  /** Set while editing the pending revision of this finalized document (its number). */
  revisionOf?: string | null;
  /** While revising: the customer the issued document has, to say when the revision moves it. */
  issuedCustomerId?: string | null;
}) {
  const { t, i18n } = useTranslation();
  const format = useFormat();
  const navigate = useNavigate();
  const { documents, customers, products } = useServices();
  const language = asLanguage(i18n.resolvedLanguage);
  const formId = useId();

  const [input, setInput] = useState<DocumentDraftInput>(initial);
  const [preview, setPreview] = useState<DraftPreview | null>(null);
  const [previewErrors, setPreviewErrors] = useState<readonly FieldError[]>([]);
  const [saveErrors, setSaveErrors] = useState<readonly FieldError[]>([]);
  const [error, setError] = useState<AppError | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState<"finalize" | "delete" | null>(null);
  /** The saved draft shown in the preview viewer. */
  const [previewing, setPreviewing] = useState<string | null>(null);
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [customerQuery, setCustomerQuery] = useState("");
  const [customerResults, setCustomerResults] = useState<readonly CustomerListItem[]>([]);
  const [productQuery, setProductQuery] = useState("");
  const [productResults, setProductResults] = useState<readonly ProductListItem[]>([]);
  const customerRequest = useRef(0);
  const productRequest = useRef(0);

  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      void documents.preview(input).then(
        (result) => {
          if (!active) return;
          setPreview(result);
          setPreviewErrors([]);
        },
        (cause: unknown) => {
          if (!active) return;
          setPreview(null);
          setPreviewErrors(cause instanceof DocumentValidationError ? cause.fields : []);
        },
      );
    }, 150);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [documents, input]);

  useEffect(() => {
    if (input.customerId === null) return;
    let active = true;
    void customers.get(input.customerId).then(
      (found) => {
        if (active) setCustomer(found);
      },
      () => {
        if (active) setCustomer(null);
      },
    );
    return () => {
      active = false;
    };
  }, [customers, input.customerId]);

  useEffect(() => {
    if (customerQuery.trim() === "") return;
    const id = ++customerRequest.current;
    void customers.search(customerQuery).then(
      (found) => {
        if (customerRequest.current === id) setCustomerResults(found.slice(0, 8));
      },
      () => {
        if (customerRequest.current === id) setCustomerResults([]);
      },
    );
  }, [customers, customerQuery]);

  useEffect(() => {
    if (productQuery.trim() === "") return;
    const id = ++productRequest.current;
    void products.listProductCandidates(productQuery).then(
      (found) => {
        if (productRequest.current === id) setProductResults(found.slice(0, 8));
      },
      () => {
        if (productRequest.current === id) setProductResults([]);
      },
    );
  }, [products, productQuery]);

  const selectedCustomer = customer && customer.id === input.customerId ? customer : null;
  const shownCustomers = customerQuery.trim() === "" ? [] : customerResults;
  const shownProducts = productQuery.trim() === "" ? [] : productResults;
  const fields = saveErrors.length > 0 ? saveErrors : previewErrors;
  const errors = errorsByPath(fields);
  const errorAt = (path: string) => {
    const code = errors.get(path);
    return code ? validationMessage(t, code) : undefined;
  };
  const calculation = preview?.calculation ?? null;
  const taxType = preview?.taxContext?.taxType ?? null;

  const patch = (partial: Partial<DocumentDraftInput>) => {
    setSaveErrors([]);
    setError(null);
    setInput((current) => ({ ...current, ...partial }));
  };
  const patchLine = (index: number, partial: Partial<DraftLineInput>) => {
    setSaveErrors([]);
    setInput((current) => ({ ...current, lines: current.lines.map((line, i) => (i === index ? { ...line, ...partial } : line)) }));
  };

  const addProduct = async (productId: string) => {
    try {
      const line = await documents.lineFromProduct(productId);
      setInput((current) => ({ ...current, lines: [...current.lines, line] }));
      setProductQuery("");
    } catch (cause) {
      if (cause instanceof DocumentValidationError) setSaveErrors(cause.fields);
      else setError(toAppError(cause));
    }
  };

  const save = async () => {
    setBusy(true);
    setSaveErrors([]);
    setError(null);
    try {
      return documentId ? await documents.updateDraft(documentId, input) : await documents.createDraft(type, input);
    } catch (cause) {
      if (cause instanceof DocumentValidationError) setSaveErrors(cause.fields);
      else {
        const appError = toAppError(cause);
        setError(appError);
        logger.error("Document save failed", { code: appError.code, detail: appError.detail });
      }
      return null;
    } finally {
      setBusy(false);
    }
  };

  const onSave = async () => {
    const saved = await save();
    if (saved) await navigate(`/documents/${saved.id}`, { replace: true, state: { notice: "saved" } });
  };

  const onFinalize = async () => {
    setConfirming(null);
    const saved = await save();
    if (!saved) return;
    setBusy(true);
    try {
      const finalized = await documents.finalize(saved.id);
      await navigate(`/documents/${finalized.id}`, { replace: true, state: { notice: "finalized" } });
    } catch (cause) {
      if (cause instanceof DocumentValidationError) setSaveErrors(cause.fields);
      else {
        const appError = toAppError(cause);
        setError(appError);
        logger.error("Document finalize failed", { code: appError.code, detail: appError.detail });
      }
    } finally {
      setBusy(false);
    }
  };

  // Saves first so the preview shows exactly what is on screen; reopening it after edits shows them.
  const onPreview = async () => {
    const saved = await save();
    if (saved) setPreviewing(saved.id);
  };

  const onDelete = async () => {
    if (!documentId) return;
    setConfirming(null);
    setBusy(true);
    try {
      if (revisionOf !== null) {
        await documents.discardRevision(documentId);
        await navigate(`/documents/${documentId}`, { replace: true });
      } else {
        await documents.deleteDraft(documentId);
        await navigate("/documents", { replace: true });
      }
    } catch (cause) {
      setError(toAppError(cause));
    } finally {
      setBusy(false);
    }
  };

  const general = fields.filter((field) => GENERAL_PATHS.includes(field.path));
  const customerState = selectedCustomer?.stateCode ?? null;

  return (
    <form
      className="mx-auto max-w-5xl"
      onSubmit={(event) => {
        event.preventDefault();
        void onSave();
      }}
    >
      <PageHeader
        title={documentId ? t(`documents.types.${type}`) : t(`documents.new.${type}`)}
        subtitle={
          revisionOf !== null
            ? t("documents.revision.editing", { number: revisionOf })
            : t("documents.status", { status: t("documents.statuses.DRAFT") })
        }
        actions={
          <Link to="/documents" className={linkButtonClass}>
            {t("documents.actions.back")}
          </Link>
        }
      />

      <div className="flex flex-col gap-4">
        {notice === "saved" && saveErrors.length === 0 && (
          <p role="status" className="text-brand-700">
            {t("documents.saved")}
          </p>
        )}
        {saveErrors.length > 0 && (
          <div role="alert" className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-red-800">
            <p>{t("errors.validation")}</p>
            {general.length > 0 && (
              <ul className="mt-1 list-disc pl-5">
                {general.map((field) => (
                  <li key={`${field.path}-${field.code}`}>{validationMessage(t, field.code)}</li>
                ))}
              </ul>
            )}
          </div>
        )}
        {error && (
          <p role="alert" className="text-red-700">
            {t(error.messageKey, error.params)}
          </p>
        )}

        <Panel title={t("documents.sections.customer")}>
          {revisionOf !== null && issuedCustomerId !== null && input.customerId !== null && input.customerId !== issuedCustomerId && (
            <p role="status" className="mb-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-amber-950">
              {t("documents.revision.customerChanged")}
            </p>
          )}
          {selectedCustomer ? (
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="font-medium text-zinc-900">{selectedCustomer.name}</p>
                {selectedCustomer.gstin && (
                  <p className="font-mono text-zinc-600">{t("documents.fields.customerGstin", { gstin: selectedCustomer.gstin })}</p>
                )}
                {selectedCustomer.stateCode && <p className="text-zinc-600">{companyStateName(language, selectedCustomer.stateCode)}</p>}
              </div>
              <Button
                onClick={() => {
                  patch({ customerId: null });
                }}
              >
                {t("documents.fields.changeCustomer")}
              </Button>
            </div>
          ) : (
            <div>
              <p className="mb-2 text-zinc-500">{t("documents.fields.noCustomer")}</p>
              <input
                type="search"
                value={customerQuery}
                onChange={(event) => {
                  setCustomerQuery(event.target.value);
                }}
                aria-label={t("documents.fields.customerSearch")}
                placeholder={t("documents.fields.customerSearch")}
                className={`${controlClass(Boolean(errorAt("customer")))} max-w-md`}
              />
              {errorAt("customer") && <p className="mt-1 text-red-700">{errorAt("customer")}</p>}
              <ul className="mt-2 flex flex-col gap-1">
                {shownCustomers.map((item) => (
                  <li key={item.id} className="flex items-center justify-between gap-3 border-b border-zinc-100 py-1">
                    <span className={item.isActive ? "text-zinc-900" : "text-zinc-400"}>
                      {item.name}
                      {item.gstin && <span className="ml-2 font-mono text-zinc-500">{item.gstin}</span>}
                    </span>
                    <Button
                      disabled={!item.isActive}
                      aria-label={`${t("documents.fields.chooseCustomer")} ${item.name}`}
                      onClick={() => {
                        patch({ customerId: item.id });
                        setCustomerQuery("");
                      }}
                    >
                      {t("documents.fields.chooseCustomer")}
                    </Button>
                  </li>
                ))}
              </ul>
              <Link to="/customers/new" className="mt-2 inline-block text-brand-700">
                {t("documents.fields.addCustomer")}
              </Link>
            </div>
          )}
        </Panel>

        <Panel title={t("documents.sections.details")}>
          {revisionOf === null && (
            <div className="mb-3 flex flex-col gap-1">
              <Field id={`${formId}-number`} label={t("documents.number.label")} error={errorAt("number")}>
                <input
                  id={`${formId}-number`}
                  value={input.number ?? ""}
                  maxLength={8}
                  autoCapitalize="characters"
                  aria-describedby={`${formId}-number-help`}
                  onChange={(event) => {
                    patch({ number: event.target.value.toUpperCase() });
                  }}
                  className={`${controlClass(Boolean(errorAt("number")))} max-w-[12rem] font-mono`}
                />
              </Field>
              <p id={`${formId}-number-help`} className="text-zinc-500">
                {t("documents.number.help")}
              </p>
              <NumberCheckNotice
                describe
                request={{ type, documentId, documentDate: input.documentDate, number: input.number ?? "" }}
              />
            </div>
          )}
          <div className="grid gap-3 sm:grid-cols-3">
            <Field id={`${formId}-date`} label={t("documents.fields.documentDate")} error={errorAt("documentDate")}>
              <input
                id={`${formId}-date`}
                type="date"
                value={input.documentDate}
                onChange={(event) => {
                  patch({ documentDate: event.target.value });
                }}
                className={controlClass(Boolean(errorAt("documentDate")))}
              />
            </Field>
            {type === "QUOTATION" ? (
              <Field id={`${formId}-valid`} label={t("documents.fields.validUntil")} error={errorAt("validUntil")}>
                <input
                  id={`${formId}-valid`}
                  type="date"
                  value={input.validUntil}
                  onChange={(event) => {
                    patch({ validUntil: event.target.value });
                  }}
                  className={controlClass(Boolean(errorAt("validUntil")))}
                />
              </Field>
            ) : (
              <Field id={`${formId}-due`} label={t("documents.fields.dueDate")} error={errorAt("dueDate")}>
                <input
                  id={`${formId}-due`}
                  type="date"
                  value={input.dueDate}
                  onChange={(event) => {
                    patch({ dueDate: event.target.value });
                  }}
                  className={controlClass(Boolean(errorAt("dueDate")))}
                />
              </Field>
            )}
            <Field id={`${formId}-payment`} label={t("documents.fields.paymentTerms")} error={errorAt("paymentTerms")}>
              <input
                id={`${formId}-payment`}
                value={input.paymentTerms}
                onChange={(event) => {
                  patch({ paymentTerms: event.target.value });
                }}
                className={controlClass(Boolean(errorAt("paymentTerms")))}
              />
            </Field>
            <Field id={`${formId}-ref`} label={t("documents.fields.customerReference")} error={errorAt("customerReference")}>
              <input
                id={`${formId}-ref`}
                value={input.customerReference}
                onChange={(event) => {
                  patch({ customerReference: event.target.value });
                }}
                className={controlClass(Boolean(errorAt("customerReference")))}
              />
            </Field>
            <Field id={`${formId}-refdate`} label={t("documents.fields.customerReferenceDate")} error={errorAt("customerReferenceDate")}>
              <input
                id={`${formId}-refdate`}
                type="date"
                value={input.customerReferenceDate}
                onChange={(event) => {
                  patch({ customerReferenceDate: event.target.value });
                }}
                className={controlClass(Boolean(errorAt("customerReferenceDate")))}
              />
            </Field>
            <Field id={`${formId}-internal`} label={t("documents.fields.internalReference")} error={errorAt("internalReference")}>
              <input
                id={`${formId}-internal`}
                value={input.internalReference}
                onChange={(event) => {
                  patch({ internalReference: event.target.value });
                }}
                className={controlClass(Boolean(errorAt("internalReference")))}
              />
            </Field>
          </div>
        </Panel>

        <SpiralPanel type={type} input={input} patch={patch} errorAt={errorAt} />

        <Panel title={t("documents.sections.items")}>
          <input
            type="search"
            value={productQuery}
            onChange={(event) => {
              setProductQuery(event.target.value);
            }}
            aria-label={t("documents.fields.productSearch")}
            placeholder={t("documents.fields.productSearch")}
            className={`${controlClass(false)} max-w-md`}
          />
          {errorAt("product") && <p className="mt-1 text-red-700">{errorAt("product")}</p>}
          <ul className="mt-2 flex flex-col gap-1">
            {shownProducts.map((item) => (
              <li key={item.id} className="flex items-center justify-between gap-3 border-b border-zinc-100 py-1">
                <span className={item.isActive ? "text-zinc-900" : "text-zinc-400"}>
                  {item.name}
                  {item.hsnSac && <span className="ml-2 font-mono text-zinc-500">{item.hsnSac}</span>}
                  {item.currentPricePaise !== null && <span className="ml-2 text-zinc-500">{format.money(item.currentPricePaise)}</span>}
                </span>
                <Button
                  disabled={!item.isActive}
                  aria-label={`${t("documents.fields.addProduct")} ${item.name}`}
                  onClick={() => {
                    void addProduct(item.id);
                  }}
                >
                  <Plus className="size-4" aria-hidden />
                  {t("documents.fields.addProduct")}
                </Button>
              </li>
            ))}
          </ul>

          {input.lines.length === 0 ? (
            <p className="mt-3 text-zinc-500">{t("documents.fields.noItems")}</p>
          ) : (
            <div className="mt-3 flex flex-col gap-3">
              {input.lines.map((line, index) => {
                const at = (field: string) => errorAt(`lines.${String(index)}.${field}`);
                const calculated = calculation?.lines[index];
                const overridden =
                  calculated !== undefined && line.approvedPricePaise !== null && calculated.unitPricePaise !== line.approvedPricePaise;
                return (
                  <fieldset key={`${String(index)}-${line.productId ?? ""}`} className="rounded border border-zinc-200 p-3">
                    <legend className="px-1 font-medium text-zinc-900">
                      {index + 1}. {line.productName}
                      {line.hsnSac && <span className="ml-2 font-mono text-zinc-500">{line.hsnSac}</span>}
                    </legend>
                    <div className="grid gap-3 sm:grid-cols-6">
                      <Field id={`${formId}-qty-${String(index)}`} label={t("documents.fields.quantity")} error={at("quantity")}>
                        <div className="flex items-center gap-1">
                          <input
                            id={`${formId}-qty-${String(index)}`}
                            value={line.quantity}
                            inputMode="decimal"
                            onChange={(event) => {
                              patchLine(index, { quantity: event.target.value });
                            }}
                            className={controlClass(Boolean(at("quantity")))}
                          />
                          <span className="text-zinc-500">{unitText(language, line.unit)}</span>
                        </div>
                      </Field>
                      <Field
                        id={`${formId}-price-${String(index)}`}
                        label={t("documents.fields.unitPrice")}
                        error={at("unitPrice")}
                        className="sm:col-span-2"
                      >
                        <input
                          id={`${formId}-price-${String(index)}`}
                          value={line.unitPrice}
                          inputMode="decimal"
                          onChange={(event) => {
                            patchLine(index, { unitPrice: event.target.value });
                          }}
                          className={controlClass(Boolean(at("unitPrice")))}
                        />
                        {line.approvedPricePaise !== null && (
                          <p className={`mt-1 ${overridden ? "text-amber-700" : "text-zinc-500"}`}>
                            {overridden
                              ? t("documents.fields.priceOverride", { price: format.money(line.approvedPricePaise) })
                              : t("documents.fields.approvedPrice", { price: format.money(line.approvedPricePaise) })}
                          </p>
                        )}
                      </Field>
                      <Field id={`${formId}-dkind-${String(index)}`} label={t("documents.fields.discountKind")}>
                        <select
                          id={`${formId}-dkind-${String(index)}`}
                          value={line.discountKind}
                          onChange={(event) => {
                            const kind: DiscountKind = DISCOUNT_KINDS.find((item) => item === event.target.value) ?? "NONE";
                            patchLine(index, { discountKind: kind, discountValue: kind === "NONE" ? "" : line.discountValue });
                          }}
                          className={controlClass(false)}
                        >
                          <option value="NONE">{t("documents.fields.discountNone")}</option>
                          <option value="PERCENT">{t("documents.fields.discountPercent")}</option>
                          <option value="FIXED">{t("documents.fields.discountFixed")}</option>
                        </select>
                      </Field>
                      <Field id={`${formId}-dval-${String(index)}`} label={t("documents.fields.discountValue")} error={at("discount")}>
                        <input
                          id={`${formId}-dval-${String(index)}`}
                          value={line.discountValue}
                          disabled={line.discountKind === "NONE"}
                          inputMode="decimal"
                          onChange={(event) => {
                            patchLine(index, { discountValue: event.target.value });
                          }}
                          className={controlClass(Boolean(at("discount")))}
                        />
                      </Field>
                      <Field id={`${formId}-gst-${String(index)}`} label={t("documents.fields.gstRate")} error={at("gstRate")}>
                        <select
                          id={`${formId}-gst-${String(index)}`}
                          value={line.gstRateBp === null ? "" : String(line.gstRateBp)}
                          onChange={(event) => {
                            const rate = SUPPORTED_GST_RATES_BP.find((item) => String(item) === event.target.value) ?? null;
                            patchLine(index, { gstRateBp: rate });
                          }}
                          className={controlClass(Boolean(at("gstRate")))}
                        >
                          <option value="">—</option>
                          {SUPPORTED_GST_RATES_BP.map((rate) => (
                            <option key={rate} value={String(rate)}>
                              {format.percent(rate)}
                            </option>
                          ))}
                        </select>
                      </Field>
                    </div>
                    <div className="mt-2 flex items-center justify-between gap-3 text-zinc-700">
                      <span>
                        {calculated && (
                          <>
                            {t("documents.fields.lineTaxable")}: <span className="tabular-nums">{format.money(calculated.taxablePaise)}</span>
                            {" · "}
                            {t("documents.fields.lineTotal")}:{" "}
                            <span className="font-medium tabular-nums text-zinc-900">{format.money(calculated.lineTotalPaise)}</span>
                          </>
                        )}
                      </span>
                      <Button
                        variant="ghost"
                        aria-label={t("documents.fields.removeLine", { name: line.productName })}
                        onClick={() => {
                          setInput((current) => ({ ...current, lines: current.lines.filter((_, i) => i !== index) }));
                        }}
                      >
                        <Trash2 className="size-4" aria-hidden />
                      </Button>
                    </div>
                  </fieldset>
                );
              })}
            </div>
          )}
        </Panel>

        <Panel title={t("documents.sections.tax")}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field id={`${formId}-pos`} label={t("documents.fields.placeOfSupply")} error={errorAt("placeOfSupply")}>
              <select
                id={`${formId}-pos`}
                value={input.placeOfSupplyStateCode}
                onChange={(event) => {
                  patch({ placeOfSupplyStateCode: event.target.value });
                }}
                className={controlClass(Boolean(errorAt("placeOfSupply")))}
              >
                <option value="">
                  {t("documents.fields.placeOfSupplyCustomer")}
                  {customerState ? ` (${customerState} · ${companyStateName(language, customerState)})` : ""}
                </option>
                {GST_STATES.map((state) => (
                  <option key={state.code} value={state.code}>
                    {state.code} · {companyStateName(language, state.code)}
                  </option>
                ))}
              </select>
            </Field>
            <p className="self-end pb-1 text-zinc-700">
              {taxType === "INTRA"
                ? t("documents.fields.taxIntra")
                : taxType === "INTER"
                  ? t("documents.fields.taxInter")
                  : t("documents.fields.taxUnknown")}
            </p>
            <Field id={`${formId}-issuer-address`} label={t("documents.fields.issuerAddress")} error={errorAt("issuerAddressKind")}>
              <select
                id={`${formId}-issuer-address`}
                value={input.issuerAddressKind}
                onChange={(event) => {
                  patch({ issuerAddressKind: event.target.value });
                }}
                className={controlClass(Boolean(errorAt("issuerAddressKind")))}
              >
                <option value="">{t("documents.fields.issuerAddressDefault")}</option>
                <option value="REGISTERED">{t("documents.fields.addressKinds.REGISTERED")}</option>
                <option value="PLANT">{t("documents.fields.addressKinds.PLANT")}</option>
              </select>
            </Field>
            <Field id={`${formId}-bank-details`} label={t("documents.fields.showBankDetails")}>
              <select
                id={`${formId}-bank-details`}
                value={input.showBankDetails}
                onChange={(event) => {
                  patch({ showBankDetails: event.target.value });
                }}
                className={controlClass(false)}
              >
                <option value="">{t("documents.fields.bankDetailsChoices.DEFAULT")}</option>
                <option value="SHOW">{t("documents.fields.bankDetailsChoices.SHOW")}</option>
                <option value="HIDE">{t("documents.fields.bankDetailsChoices.HIDE")}</option>
              </select>
            </Field>
          </div>
        </Panel>

        <Panel title={t("documents.sections.advances")}>
          <div className="flex flex-col gap-2">
            {input.advances.map((advance, index) => {
              const at = (field: string) => errorAt(`advances.${String(index)}.${field}`);
              const setAdvance = (partial: Partial<DocumentDraftInput["advances"][number]>) => {
                setSaveErrors([]);
                setInput((current) => ({
                  ...current,
                  advances: current.advances.map((item, i) => (i === index ? { ...item, ...partial } : item)),
                }));
              };
              return (
                <div key={String(index)} className="grid items-end gap-3 sm:grid-cols-[10rem_12rem_1fr_auto]">
                  <Field id={`${formId}-adate-${String(index)}`} label={t("documents.fields.advanceDate")} error={at("receivedOn")}>
                    <input
                      id={`${formId}-adate-${String(index)}`}
                      type="date"
                      value={advance.receivedOn}
                      onChange={(event) => {
                        setAdvance({ receivedOn: event.target.value });
                      }}
                      className={controlClass(Boolean(at("receivedOn")))}
                    />
                  </Field>
                  <Field id={`${formId}-aamt-${String(index)}`} label={t("documents.fields.advanceAmount")} error={at("amount")}>
                    <input
                      id={`${formId}-aamt-${String(index)}`}
                      value={advance.amount}
                      inputMode="decimal"
                      onChange={(event) => {
                        setAdvance({ amount: event.target.value });
                      }}
                      className={controlClass(Boolean(at("amount")))}
                    />
                  </Field>
                  <Field id={`${formId}-aref-${String(index)}`} label={t("documents.fields.advanceReference")} error={at("reference")}>
                    <input
                      id={`${formId}-aref-${String(index)}`}
                      value={advance.reference}
                      onChange={(event) => {
                        setAdvance({ reference: event.target.value });
                      }}
                      className={controlClass(Boolean(at("reference")))}
                    />
                  </Field>
                  <Button
                    variant="ghost"
                    aria-label={t("documents.fields.removeAdvance", { number: index + 1 })}
                    onClick={() => {
                      setInput((current) => ({ ...current, advances: current.advances.filter((_, i) => i !== index) }));
                    }}
                  >
                    <Trash2 className="size-4" aria-hidden />
                  </Button>
                </div>
              );
            })}
            {errorAt("advances") && <p className="text-red-700">{errorAt("advances")}</p>}
            <div>
              <Button
                onClick={() => {
                  setInput((current) => ({
                    ...current,
                    advances: [...current.advances, { receivedOn: current.documentDate, amount: "", reference: "" }],
                  }));
                }}
              >
                <Plus className="size-4" aria-hidden />
                {t("documents.fields.addAdvance")}
              </Button>
            </div>
          </div>
        </Panel>

        <Panel title={t("documents.sections.terms")}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field id={`${formId}-terms-presentation`} label={t("documents.fields.termsPresentation")} error={errorAt("termsPresentation")}>
              <select
                id={`${formId}-terms-presentation`}
                value={input.termsPresentation}
                onChange={(event) => {
                  patch({ termsPresentation: event.target.value });
                }}
                className={controlClass(Boolean(errorAt("termsPresentation")))}
              >
                <option value="">{t("documents.fields.termsChoices.DEFAULT")}</option>
                <option value="PAGE">{t("documents.fields.termsChoices.PAGE")}</option>
                <option value="QR">{t("documents.fields.termsChoices.QR")}</option>
              </select>
            </Field>
            {(["terms", "declaration", "notes"] as const).map((key) => (
              <Field key={key} id={`${formId}-${key}`} label={t(`documents.fields.${key}`)} error={errorAt(key)} className="sm:col-span-2">
                <textarea
                  id={`${formId}-${key}`}
                  value={input[key]}
                  onChange={(event) => {
                    const partial: Partial<DocumentDraftInput> = {};
                    partial[key] = event.target.value;
                    patch(partial);
                  }}
                  aria-describedby={key === "terms" ? `${formId}-terms-qr-size` : undefined}
                  className={textareaClass}
                />
                {key === "terms" && input.terms.trim() !== "" && input.termsPresentation !== "PAGE" ? (
                  <TermsQrLinkNote id={`${formId}-terms-qr-size`} type={type} />
                ) : null}
              </Field>
            ))}
            <Field id={`${formId}-jurisdiction`} label={t("documents.fields.jurisdiction")} error={errorAt("jurisdiction")}>
              <input
                id={`${formId}-jurisdiction`}
                value={input.jurisdiction}
                onChange={(event) => {
                  patch({ jurisdiction: event.target.value });
                }}
                className={controlClass(Boolean(errorAt("jurisdiction")))}
              />
            </Field>
          </div>
        </Panel>

        <Panel title={t("documents.sections.summary")}>
          <div className="mb-3 max-w-xs">
            <Field id={`${formId}-round`} label={t("documents.fields.roundingAdjustment")} error={errorAt("roundingAdjustment")}>
              <input
                id={`${formId}-round`}
                value={input.roundingAdjustment}
                inputMode="decimal"
                onChange={(event) => {
                  patch({ roundingAdjustment: event.target.value });
                }}
                className={controlClass(Boolean(errorAt("roundingAdjustment")))}
              />
            </Field>
          </div>
          {calculation ? (
            <TotalsTable totals={calculation} taxType={taxType} />
          ) : (
            <p className="text-zinc-500">{t("documents.summary.notCalculated")}</p>
          )}
        </Panel>

        <div className="flex flex-wrap items-center gap-2">
          {confirming ? (
            <>
              <p className="w-full text-zinc-700">
                {confirming === "finalize" ? t("documents.actions.finalizeHelp") : t("documents.actions.deleteHelp")}
              </p>
              <Button
                variant="primary"
                disabled={busy}
                onClick={() => {
                  void (confirming === "finalize" ? onFinalize() : onDelete());
                }}
              >
                {confirming === "finalize" ? t("documents.actions.confirmFinalize") : t("documents.actions.confirmDelete")}
              </Button>
              <Button
                onClick={() => {
                  setConfirming(null);
                }}
              >
                {t("common.cancel")}
              </Button>
            </>
          ) : (
            <>
              <Button type="submit" variant="primary" disabled={busy}>
                {busy ? t("common.saving") : t("documents.actions.saveDraft")}
              </Button>
              <Button
                disabled={busy}
                onClick={() => {
                  void onPreview();
                }}
              >
                {t("preview.button")}
              </Button>
              {documentId && (
                <Button
                  disabled={busy}
                  onClick={() => {
                    setConfirming("finalize");
                  }}
                >
                  {revisionOf !== null ? t("documents.revision.finalize") : t("documents.actions.finalize")}
                </Button>
              )}
              {documentId && (
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    setConfirming("delete");
                  }}
                >
                  {revisionOf !== null ? t("documents.revision.discard") : t("documents.actions.deleteDraft")}
                </Button>
              )}
            </>
          )}
        </div>
      </div>
      {previewing && (
        <DraftPreviewViewer
          documentId={previewing}
          onBack={() => {
            setPreviewing(null);
          }}
          onFinalize={() => {
            setPreviewing(null);
            setConfirming("finalize");
          }}
        />
      )}
    </form>
  );
}

/** Which link the QR will open, or that the full page is printed because no link is set. */
function TermsQrLinkNote({ id, type }: { id: string; type: DocumentType }) {
  const { t } = useTranslation();
  const { company } = useServices();
  const [url, setUrl] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    company
      .current()
      .then((profile) => {
        if (live) setUrl(profile?.termsUrlByType[type] ?? null);
      })
      .catch(() => {
        if (live) setUrl(null);
      });
    return () => {
      live = false;
    };
  }, [company, type]);
  if (url === undefined) return null;
  return url ? (
    <p id={id} className="mt-1 text-zinc-500">
      {t("documents.fields.termsQrLink", { url })}
    </p>
  ) : (
    <p id={id} className="mt-1 text-amber-800">
      {t("documents.fields.termsQrNoLink")}
    </p>
  );
}
