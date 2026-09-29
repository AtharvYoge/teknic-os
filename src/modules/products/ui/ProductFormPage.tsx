import { useEffect, useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import { useServices } from "@/app/app-context";
import { useFormat } from "@/app/use-format";
import { Button } from "@/components/ui/Button";
import { PageHeader } from "@/components/ui/PageHeader";
import { Panel } from "@/components/ui/Panel";
import { toAppError, type AppError } from "@/core/errors";
import { logger } from "@/core/logging";
import { GST_RATES_BP, PRODUCT_UNITS, type ProductUnit } from "../domain/catalog";
import { ProductDuplicateError } from "../domain/errors";
import { emptyProductInput, productToInput, type ProductInput, type ProductNameMatch, type ProductPrice } from "../domain/model";
import { parsePricePaise, ProductValidationError, type FieldError, type ProductValidationCode } from "../domain/validation";

const controlClass = (invalid: boolean) =>
  `h-8 w-full rounded border bg-white px-2 outline-none ${invalid ? "border-red-600" : "border-zinc-300"}`;

function message(t: (key: `products.validation.${ProductValidationCode}`) => string, code: ProductValidationCode): string {
  switch (code) {
    case "required":
      return t("products.validation.required");
    case "tooLong":
      return t("products.validation.tooLong");
    case "tooMany":
      return t("products.validation.tooMany");
    case "price":
      return t("products.validation.price");
    case "gstRate":
      return t("products.validation.gstRate");
    case "unit":
      return t("products.validation.unit");
    case "hsn":
      return t("products.validation.hsn");
    case "duplicateAlias":
      return t("products.validation.duplicateAlias");
    case "aliasIsName":
      return t("products.validation.aliasIsName");
    case "unknownAlias":
      return t("products.validation.unknownAlias");
    default: {
      const exhaustive: never = code;
      return exhaustive;
    }
  }
}

function unitLabel(t: (key: `products.units.${ProductUnit}`) => string, unit: ProductUnit): string {
  switch (unit) {
    case "NOS":
      return t("products.units.NOS");
    case "SET":
      return t("products.units.SET");
    case "UNIT":
      return t("products.units.UNIT");
    case "KG":
      return t("products.units.KG");
    case "MTR":
      return t("products.units.MTR");
    case "SQFT":
      return t("products.units.SQFT");
    case "MONTH":
      return t("products.units.MONTH");
    case "SERVICE":
      return t("products.units.SERVICE");
    default: {
      const exhaustive: never = unit;
      return exhaustive;
    }
  }
}

function firstErrors(fields: readonly FieldError[]): ReadonlyMap<string, ProductValidationCode> {
  const map = new Map<string, ProductValidationCode>();
  for (const field of fields) if (!map.has(field.path)) map.set(field.path, field.code);
  return map;
}

function Field({
  id,
  label,
  error,
  children,
  className = "",
}: {
  id: string;
  label: string;
  error?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1 block text-zinc-600">
        {label}
      </label>
      {children}
      {error && (
        <p id={`${id}-error`} className="mt-1 text-red-700">
          {error}
        </p>
      )}
    </div>
  );
}

function pricesDiffer(current: string, baseline: string): boolean {
  const left = parsePricePaise(current);
  const right = parsePricePaise(baseline);
  return left.ok && right.ok && left.paise !== right.paise;
}

/** Create and edit. The canonical name is the only required field. Price history is not edited here. */
export function ProductFormPage() {
  const { productId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const arrivedSaved = (location.state as { saved?: boolean } | null)?.saved === true;
  const { t } = useTranslation();
  const format = useFormat();
  const { products } = useServices();
  const formId = useId();

  const [input, setInput] = useState<ProductInput>(emptyProductInput);
  const [baselinePrice, setBaselinePrice] = useState("");
  const [aliasDraft, setAliasDraft] = useState("");
  const [history, setHistory] = useState<readonly ProductPrice[]>([]);
  const [active, setActive] = useState(true);
  const [fieldErrors, setFieldErrors] = useState<readonly FieldError[]>([]);
  const [duplicate, setDuplicate] = useState<ProductDuplicateError | null>(null);
  const [similar, setSimilar] = useState<readonly ProductNameMatch[]>([]);
  const [error, setError] = useState<AppError | null>(null);
  const [missing, setMissing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(arrivedSaved);
  const [ready, setReady] = useState(!productId);
  const [confirming, setConfirming] = useState<"deactivate" | "reactivate" | null>(null);
  const [seenProductId, setSeenProductId] = useState(productId);
  if (productId !== seenProductId) {
    setSeenProductId(productId);
    if (!arrivedSaved) {
      setSaved(false);
      setFieldErrors([]);
      setDuplicate(null);
      setSimilar([]);
      setError(null);
      setConfirming(null);
      setAliasDraft("");
      setHistory([]);
      setMissing(false);
      setReady(!productId);
      if (!productId) {
        setInput(emptyProductInput());
        setBaselinePrice("");
        setActive(true);
      }
    }
  }

  useEffect(() => {
    if (!productId) return;
    let activeLoad = true;
    void products.findProduct(productId).then(
      (product) => {
        if (!activeLoad) return;
        const next = productToInput(product);
        setInput(next);
        setBaselinePrice(next.price);
        setActive(product.isActive);
        setMissing(false);
        setReady(true);
      },
      (cause: unknown) => {
        if (!activeLoad) return;
        setMissing(true);
        setReady(true);
        setError(toAppError(cause));
      },
    );
    void products.priceHistory(productId).then(
      (rows) => {
        if (activeLoad) setHistory(rows);
      },
      () => {
        if (activeLoad) setHistory([]);
      },
    );
    return () => {
      activeLoad = false;
    };
  }, [productId, products]);

  const errors = firstErrors(fieldErrors);
  const errorAt = (path: string) => {
    const code = errors.get(path);
    return code ? message(t, code) : undefined;
  };

  const clearResult = () => {
    setSaved(false);
    setDuplicate(null);
    setFieldErrors([]);
    setError(null);
  };

  const patch = (partial: Partial<ProductInput>) => {
    clearResult();
    setInput((current) => ({ ...current, ...partial }));
  };

  const addAlias = () => {
    const alias = aliasDraft.trim().replace(/\s+/g, " ");
    if (alias === "") return;
    clearResult();
    setInput((current) => ({ ...current, aliases: [...current.aliases, alias] }));
    setAliasDraft("");
  };

  const save = async () => {
    setSaving(true);
    clearResult();
    try {
      const savedProduct = productId ? await products.update(productId, input) : await products.create(input);
      const next = productToInput(savedProduct);
      setInput(next);
      setBaselinePrice(next.price);
      setActive(savedProduct.isActive);
      setSaved(true);
      if (productId) setHistory(await products.priceHistory(productId));
      if (!productId) await navigate(`/products/${savedProduct.id}`, { replace: true, state: { saved: true } });
    } catch (cause) {
      if (cause instanceof ProductDuplicateError) setDuplicate(cause);
      else if (cause instanceof ProductValidationError) setFieldErrors(cause.fields);
      else {
        const appError = toAppError(cause);
        setError(appError);
        logger.error("Product save failed", { code: appError.code, detail: appError.detail });
      }
    } finally {
      setSaving(false);
    }
  };

  const applyStatus = async () => {
    if (!productId || !confirming) return;
    setSaving(true);
    setError(null);
    try {
      const savedProduct =
        confirming === "deactivate" ? await products.deactivate(productId) : await products.reactivate(productId);
      setActive(savedProduct.isActive);
      setSaved(true);
      setConfirming(null);
    } catch (cause) {
      const appError = toAppError(cause);
      setError(appError);
      logger.error("Product status change failed", { code: appError.code, detail: appError.detail });
    } finally {
      setSaving(false);
    }
  };

  const checkSimilar = () => {
    void products.similarNames(input.name, productId).then(
      (matches) => {
        setSimilar(matches);
      },
      () => {
        setSimilar([]);
      },
    );
  };

  const priceChanging = productId ? pricesDiffer(input.price, baselinePrice) : input.price.trim() !== "";
  const showReason = Boolean(productId) && priceChanging;

  if (!ready) {
    return (
      <div className="mx-auto max-w-4xl">
        <p className="text-zinc-500">{t("common.loading")}</p>
      </div>
    );
  }

  if (missing) {
    return (
      <div className="mx-auto max-w-4xl">
        <PageHeader title={t("products.editTitle")} />
        <p role="alert" className="text-red-700">
          {error ? t(error.messageKey, error.params) : t("errors.productNotFound")}
        </p>
      </div>
    );
  }

  return (
    <form
      className="mx-auto max-w-4xl"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <PageHeader title={productId ? t("products.editTitle") : t("products.addTitle")} subtitle={productId ? input.name : undefined} />

      <div className="flex flex-col gap-4">
        {duplicate && (
          <div role="alert" className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-amber-950">
            <p>{t(duplicate.messageKey, duplicate.params)}</p>
            <Link to={`/products/${duplicate.existingId}`} className="mt-2 inline-block font-medium text-brand-700">
              {t("products.openExisting")}
            </Link>
          </div>
        )}
        {fieldErrors.length > 0 && (
          <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-red-800">
            {t("errors.validation")}
          </p>
        )}
        {error && !duplicate && (
          <p role="alert" className="text-red-700">
            {t(error.messageKey, error.params)}
          </p>
        )}
        {saved && (
          <p role="status" className="text-brand-700">
            {t("common.saved")}
          </p>
        )}

        <Panel title={t("products.sections.basic")}>
          <div className="grid gap-3">
            <Field id={`${formId}-name`} label={t("products.fields.name")} error={errorAt("name")}>
              <input
                id={`${formId}-name`}
                value={input.name}
                onChange={(event) => {
                  patch({ name: event.target.value });
                }}
                onBlur={checkSimilar}
                className={controlClass(Boolean(errorAt("name")))}
              />
            </Field>
            {similar.length > 0 && (
              <div className="rounded border border-zinc-200 bg-zinc-50 px-3 py-2 text-zinc-700">
                <p>{t("products.similarName")}</p>
                <ul className="mt-1">
                  {similar.map((match) => (
                    <li key={match.id}>
                      <Link to={`/products/${match.id}`} className="text-brand-700">
                        {match.name}
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <Field id={`${formId}-description`} label={t("products.fields.description")} error={errorAt("description")}>
              <textarea
                id={`${formId}-description`}
                value={input.description}
                onChange={(event) => {
                  patch({ description: event.target.value });
                }}
                className="min-h-20 w-full rounded border border-zinc-300 bg-white px-2 py-1 outline-none"
              />
            </Field>
          </div>
        </Panel>

        <Panel title={t("products.sections.tax")}>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field id={`${formId}-hsn`} label={t("products.fields.hsn")} error={errorAt("hsnSac")}>
              <input
                id={`${formId}-hsn`}
                value={input.hsnSac}
                onChange={(event) => {
                  patch({ hsnSac: event.target.value });
                }}
                inputMode="numeric"
                spellCheck={false}
                className={`${controlClass(Boolean(errorAt("hsnSac")))} font-mono`}
              />
            </Field>
            <Field id={`${formId}-gst`} label={t("products.fields.gst")} error={errorAt("gstRate")}>
              <select
                id={`${formId}-gst`}
                value={input.gstRate}
                onChange={(event) => {
                  patch({ gstRate: event.target.value });
                }}
                className={controlClass(Boolean(errorAt("gstRate")))}
              >
                <option value="">{t("products.fields.chooseGst")}</option>
                {GST_RATES_BP.map((rate) => (
                  <option key={rate} value={String(rate)}>
                    {format.percent(rate)}
                  </option>
                ))}
              </select>
            </Field>
            <Field id={`${formId}-unit`} label={t("products.fields.unit")} error={errorAt("unit")}>
              <select
                id={`${formId}-unit`}
                value={input.unit}
                onChange={(event) => {
                  patch({ unit: event.target.value });
                }}
                className={controlClass(Boolean(errorAt("unit")))}
              >
                <option value="">{t("products.fields.chooseUnit")}</option>
                {PRODUCT_UNITS.map((unit) => (
                  <option key={unit} value={unit}>
                    {unitLabel(t, unit)}
                  </option>
                ))}
              </select>
            </Field>
          </div>
        </Panel>

        <Panel title={t("products.sections.commercial")}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field id={`${formId}-price`} label={t("products.fields.price")} error={errorAt("price")}>
              <input
                id={`${formId}-price`}
                value={input.price}
                onChange={(event) => {
                  patch({ price: event.target.value });
                }}
                inputMode="decimal"
                className={controlClass(Boolean(errorAt("price")))}
              />
            </Field>
            {showReason && (
              <Field id={`${formId}-reason`} label={t("products.fields.priceReason")} error={errorAt("priceReason")}>
                <input
                  id={`${formId}-reason`}
                  value={input.priceReason}
                  onChange={(event) => {
                    patch({ priceReason: event.target.value });
                  }}
                  className={controlClass(Boolean(errorAt("priceReason")))}
                />
              </Field>
            )}
            {showReason && <p className="text-zinc-600 sm:col-span-2">{t("products.priceChange")}</p>}
            {!productId && priceChanging && (
              <Field id={`${formId}-note`} label={t("products.fields.priceNote")} error={errorAt("priceReason")}>
                <input
                  id={`${formId}-note`}
                  value={input.priceReason}
                  onChange={(event) => {
                    patch({ priceReason: event.target.value });
                  }}
                  className={controlClass(Boolean(errorAt("priceReason")))}
                />
              </Field>
            )}
          </div>
        </Panel>

        <Panel title={t("products.sections.aliases")} description={t("products.fields.aliasHint")}>
          <div className="flex gap-2">
            <input
              aria-label={t("products.fields.alias")}
              value={aliasDraft}
              onChange={(event) => {
                setAliasDraft(event.target.value);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  addAlias();
                }
              }}
              className={controlClass(Boolean(errorAt("aliases")))}
            />
            <Button
              type="button"
              onClick={() => {
                addAlias();
              }}
            >
              {t("products.fields.addAlias")}
            </Button>
          </div>
          {errorAt("aliases") && <p className="mt-2 text-red-700">{errorAt("aliases")}</p>}
          <ul className="mt-3 flex flex-col gap-1">
            {input.aliases.map((alias, index) => (
              <li key={`${alias}-${String(index)}`} className="flex items-center justify-between gap-3">
                <span>{alias}</span>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    clearResult();
                    setInput((current) => ({
                      ...current,
                      aliases: current.aliases.filter((_, itemIndex) => itemIndex !== index),
                    }));
                  }}
                >
                  {t("products.fields.removeAlias", { alias })}
                </Button>
              </li>
            ))}
          </ul>
        </Panel>

        <Panel title={t("products.sections.technical")}>
          <Field id={`${formId}-notes`} label={t("products.fields.technicalNotes")} error={errorAt("technicalNotes")}>
            <textarea
              id={`${formId}-notes`}
              value={input.technicalNotes}
              onChange={(event) => {
                patch({ technicalNotes: event.target.value });
              }}
              className="min-h-24 w-full rounded border border-zinc-300 bg-white px-2 py-1 outline-none"
            />
          </Field>
        </Panel>

        {productId && (
          <Panel title={t("products.sections.priceHistory")}>
            {history.length === 0 ? (
              <p className="text-zinc-500">{t("products.priceHistory.empty")}</p>
            ) : (
              <table className="w-full text-left text-[13px]">
                <thead className="text-zinc-500">
                  <tr>
                    <th className="py-1 font-medium">{t("products.priceHistory.date")}</th>
                    <th className="py-1 font-medium">{t("products.priceHistory.price")}</th>
                    <th className="py-1 font-medium">{t("products.priceHistory.reason")}</th>
                  </tr>
                </thead>
                <tbody>
                  {history.map((row, index) => (
                    <tr key={row.id} className="border-t border-zinc-100">
                      <td className="py-2 text-zinc-700">{format.date(row.effectiveAt, "medium")}</td>
                      <td className="py-2 text-zinc-900">{format.money(row.pricePaise, { paise: "whenNonZero" })}</td>
                      <td className="py-2 text-zinc-700">
                        {row.reason ?? (index === 0 ? t("products.priceHistory.current") : t("products.noValue"))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Panel>
        )}

        <div className="flex flex-wrap items-center gap-2">
          {confirming ? (
            <>
              <p className="w-full text-zinc-700">
                {confirming === "deactivate" ? t("products.deactivateHelp") : t("products.reactivateHelp")}
              </p>
              <Button
                type="button"
                variant="primary"
                disabled={saving}
                onClick={() => {
                  void applyStatus();
                }}
              >
                {confirming === "deactivate" ? t("products.confirmDeactivate") : t("products.confirmReactivate")}
              </Button>
              <Button
                type="button"
                onClick={() => {
                  setConfirming(null);
                }}
              >
                {t("common.cancel")}
              </Button>
            </>
          ) : (
            <>
              <Button type="submit" variant="primary" disabled={saving}>
                {saving ? t("common.saving") : t("common.save")}
              </Button>
              <Link
                to="/products"
                className="inline-flex h-8 items-center rounded border border-zinc-300 bg-white px-3 text-[13px] font-medium text-zinc-800"
              >
                {t("common.cancel")}
              </Link>
              {productId && (
                <Button
                  type="button"
                  onClick={() => {
                    setConfirming(active ? "deactivate" : "reactivate");
                  }}
                >
                  {active ? t("products.deactivate") : t("products.reactivate")}
                </Button>
              )}
              {productId && (
                <span className="text-zinc-500">
                  {t("products.status")}: {active ? t("products.active") : t("products.inactive")}
                </span>
              )}
            </>
          )}
        </div>
      </div>
    </form>
  );
}
