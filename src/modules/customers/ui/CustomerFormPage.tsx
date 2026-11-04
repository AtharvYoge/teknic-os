import { useEffect, useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import { useServices } from "@/app/app-context";
import { useIsOwner } from "@/app/session-context";
import { useFormat } from "@/app/use-format";
import { Button } from "@/components/ui/Button";
import { PageHeader } from "@/components/ui/PageHeader";
import { Panel } from "@/components/ui/Panel";
import { toAppError, type AppError } from "@/core/errors";
import { GST_STATES, compactGstin, gstStateNameEn, gstinStateCode, inspectGstin, isGstStateCode } from "@/core/india";
import { logger } from "@/core/logging";
import { asLanguage, companyStateName } from "@/i18n";
import { CustomerDocumentRegister } from "@/modules/documents/ui/CustomerDocumentRegister";
import { CustomerDuplicateError } from "../domain/errors";
import {
  customerToInput,
  emptyCustomerInput,
  type CustomerAddressInput,
  type CustomerDependencies,
  type CustomerInput,
  type CustomerNameMatch,
} from "../domain/model";
import { CustomerValidationError, type CustomerValidationCode, type FieldError } from "../domain/validation";

const controlClass = (invalid: boolean) =>
  `h-8 w-full rounded border bg-white px-2 outline-none ${invalid ? "border-red-600" : "border-zinc-300"}`;

function message(t: (key: `customers.validation.${CustomerValidationCode}`) => string, code: CustomerValidationCode): string {
  switch (code) {
    case "required":
      return t("customers.validation.required");
    case "tooLong":
      return t("customers.validation.tooLong");
    case "tooMany":
      return t("customers.validation.tooMany");
    case "gstin":
      return t("customers.validation.gstin");
    case "gstinState":
      return t("customers.validation.gstinState");
    case "pan":
      return t("customers.validation.pan");
    case "panMismatch":
      return t("customers.validation.panMismatch");
    case "udyam":
      return t("customers.validation.udyam");
    case "stateCode":
      return t("customers.validation.stateCode");
    case "pincode":
      return t("customers.validation.pincode");
    case "email":
      return t("customers.validation.email");
    case "phone":
      return t("customers.validation.phone");
    case "duplicateAlias":
      return t("customers.validation.duplicateAlias");
    case "aliasIsName":
      return t("customers.validation.aliasIsName");
    case "unknownAlias":
      return t("customers.validation.unknownAlias");
    case "trn":
      return t("customers.validation.trn");
    default: {
      const exhaustive: never = code;
      return exhaustive;
    }
  }
}

function firstErrors(fields: readonly FieldError[]): ReadonlyMap<string, CustomerValidationCode> {
  const map = new Map<string, CustomerValidationCode>();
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

function StateOptions({ language }: { language: ReturnType<typeof asLanguage> }) {
  const { t } = useTranslation();
  return (
    <>
      <option value="">{t("customers.fields.chooseState")}</option>
      {GST_STATES.map((state) => (
        <option key={state.code} value={state.code}>
          {state.code} · {companyStateName(language, state.code)}
        </option>
      ))}
    </>
  );
}

function addressStarted(address: CustomerAddressInput): boolean {
  return [address.line1, address.line2, address.line3, address.city, address.state, address.stateCode, address.pincode].some(
    (part) => part.trim() !== "",
  );
}

/** Create and edit. The canonical name is the only required field. */
/**
 * Shown before creating a customer whose name matches others. The user decides: open the
 * existing record, go back and edit, or create a separate customer. Nothing is merged.
 */
function DuplicateWarning({
  matches,
  gstin,
  onEdit,
  onCreateAnyway,
}: {
  matches: readonly CustomerNameMatch[];
  gstin: string | null;
  onEdit: () => void;
  onCreateAnyway: () => void;
}) {
  const { t } = useTranslation();
  const sameGstin = gstin !== null && matches.some((match) => match.gstin === gstin);
  return (
    <div
      role="alertdialog"
      aria-label={t("customers.duplicate.title")}
      className={`rounded-md px-4 py-3 ${sameGstin ? "border-2 border-red-400 bg-red-50 text-red-950" : "border border-amber-300 bg-amber-50 text-amber-950"}`}
    >
      <p className="font-medium">{sameGstin ? t("customers.duplicate.sameGstin") : t("customers.duplicate.title")}</p>
      <p className="mt-1 text-[13px]">{t("customers.duplicate.explain")}</p>
      <ul className="mt-2 divide-y divide-black/10">
        {matches.map((match) => (
          <li key={match.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2 text-[13px]">
            <span className="min-w-48 font-medium">{match.name}</span>
            <span className="font-mono">{match.gstin ?? t("customers.duplicate.noGstin")}</span>
            <span>{match.city ?? t("customers.noValue")}</span>
            <span>{match.isActive ? t("customers.active") : t("customers.inactive")}</span>
            {gstin !== null && match.gstin === gstin && <span className="font-semibold text-red-800">{t("customers.duplicate.gstinMatch")}</span>}
            <Link to={`/customers/${match.id}`} className="font-medium text-brand-700">
              {t("customers.duplicate.useExisting")}
            </Link>
          </li>
        ))}
      </ul>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button type="button" onClick={onEdit}>
          {t("customers.duplicate.edit")}
        </Button>
        <Button type="button" variant="primary" onClick={onCreateAnyway}>
          {t("customers.duplicate.createAnyway")}
        </Button>
      </div>
    </div>
  );
}

export function CustomerFormPage() {
  const { customerId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const arrivedState = location.state as { saved?: boolean; folderFailed?: boolean } | null;
  const arrivedSaved = arrivedState?.saved === true;
  const { t, i18n } = useTranslation();
  const { customers, documents } = useServices();
  const formId = useId();
  const language = asLanguage(i18n.resolvedLanguage);
  const isOwner = useIsOwner();
  const format = useFormat();

  const [input, setInput] = useState<CustomerInput>(emptyCustomerInput);
  const [aliasDraft, setAliasDraft] = useState("");
  const [active, setActive] = useState(true);
  const [fieldErrors, setFieldErrors] = useState<readonly FieldError[]>([]);
  const [duplicate, setDuplicate] = useState<CustomerDuplicateError | null>(null);
  const [similar, setSimilar] = useState<readonly CustomerNameMatch[]>([]);
  const [possibleDuplicates, setPossibleDuplicates] = useState<readonly CustomerNameMatch[] | null>(null);
  const [error, setError] = useState<AppError | null>(null);
  const [missing, setMissing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(arrivedSaved);
  const [folderFailed, setFolderFailed] = useState(arrivedState?.folderFailed === true);
  const [ready, setReady] = useState(!customerId);
  const [confirming, setConfirming] = useState<"deactivate" | "reactivate" | null>(null);
  const [trashedAt, setTrashedAt] = useState<string | null>(null);
  const [removal, setRemoval] = useState<CustomerDependencies | "checking" | null>(null);
  const [seenCustomerId, setSeenCustomerId] = useState(customerId);
  if (customerId !== seenCustomerId) {
    setSeenCustomerId(customerId);
    if (!arrivedSaved) {
      setSaved(false);
      setFolderFailed(false);
      setFieldErrors([]);
      setDuplicate(null);
      setSimilar([]);
      setError(null);
      setConfirming(null);
      setRemoval(null);
      setAliasDraft("");
      setMissing(false);
      setReady(!customerId);
      if (!customerId) {
        setInput(emptyCustomerInput());
        setActive(true);
        setTrashedAt(null);
      }
    }
  }

  useEffect(() => {
    if (!customerId) return;
    let activeLoad = true;
    void customers.get(customerId).then(
      (customer) => {
        if (!activeLoad) return;
        setInput(customerToInput(customer));
        setActive(customer.isActive);
        setTrashedAt(customer.trashedAt);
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
    return () => {
      activeLoad = false;
    };
  }, [customerId, customers]);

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

  const patch = (partial: Partial<CustomerInput>) => {
    clearResult();
    setInput((current) => ({ ...current, ...partial }));
  };

  const patchAddress = (key: "billingAddress" | "shippingAddress", partial: Partial<CustomerAddressInput>) => {
    clearResult();
    setInput((current) => ({ ...current, [key]: { ...current[key], ...partial } }));
  };

  const onGstin = (value: string) => {
    clearResult();
    setInput((current) => {
      const next = { ...current, gstin: value };
      const compact = compactGstin(value);
      if (!compact || inspectGstin(compact) !== "ok" || !addressStarted(current.billingAddress)) return next;
      const code = gstinStateCode(compact);
      const previous = compactGstin(current.gstin);
      const previousState = previous && inspectGstin(previous) === "ok" ? gstinStateCode(previous) : null;
      if (current.billingAddress.stateCode === "" || current.billingAddress.stateCode === previousState) {
        const billingAddress = { ...current.billingAddress, stateCode: code };
        if (billingAddress.state.trim() === "") billingAddress.state = gstStateNameEn(code);
        next.billingAddress = billingAddress;
      }
      return next;
    });
  };

  const onAddressState = (key: "billingAddress" | "shippingAddress", code: string) => {
    clearResult();
    setInput((current) => {
      const address = { ...current[key], stateCode: code };
      if (address.state.trim() === "" && isGstStateCode(code)) address.state = gstStateNameEn(code);
      return { ...current, [key]: address };
    });
  };

  const addAlias = () => {
    const text = aliasDraft.trim().replace(/\s+/g, " ");
    if (text === "") return;
    clearResult();
    setInput((current) => ({ ...current, aliases: [...current.aliases, text] }));
    setAliasDraft("");
  };

  const save = async (createAnyway = false) => {
    setSaving(true);
    clearResult();
    setPossibleDuplicates(null);
    try {
      if (!customerId && !createAnyway) {
        const matches = await customers.similarNames(input.name).catch(() => []);
        if (matches.length > 0) {
          setPossibleDuplicates(matches);
          return;
        }
      }
      const savedCustomer = customerId ? await customers.update(customerId, input) : await customers.create(input);
      setSaved(true);
      setActive(savedCustomer.isActive);
      setInput(customerToInput(savedCustomer));
      if (!customerId) {
        // The customer is saved first; a folder that cannot be made is reported, never undone.
        let failedFolder = false;
        try {
          await documents.provisionCustomerFolder(savedCustomer.id);
        } catch (cause) {
          failedFolder = true;
          const appError = toAppError(cause);
          logger.warn("Customer folder could not be created", { code: appError.code, detail: appError.detail });
        }
        setFolderFailed(failedFolder);
        await navigate(`/customers/${savedCustomer.id}`, { replace: true, state: { saved: true, folderFailed: failedFolder } });
      }
    } catch (cause) {
      if (cause instanceof CustomerDuplicateError) setDuplicate(cause);
      else if (cause instanceof CustomerValidationError) setFieldErrors(cause.fields);
      else {
        const appError = toAppError(cause);
        setError(appError);
        logger.error("Customer save failed", { code: appError.code, detail: appError.detail });
      }
    } finally {
      setSaving(false);
    }
  };

  const applyStatus = async () => {
    if (!customerId || !confirming) return;
    setSaving(true);
    setError(null);
    try {
      const savedCustomer =
        confirming === "deactivate" ? await customers.deactivate(customerId) : await customers.reactivate(customerId);
      setActive(savedCustomer.isActive);
      setSaved(true);
      setConfirming(null);
    } catch (cause) {
      const appError = toAppError(cause);
      setError(appError);
      logger.error("Customer status change failed", { code: appError.code, detail: appError.detail });
    } finally {
      setSaving(false);
    }
  };

  const failed = (label: string, cause: unknown) => {
    const appError = toAppError(cause);
    setError(appError);
    logger.error(label, { code: appError.code, detail: appError.detail });
  };

  const openRemoval = async () => {
    if (!customerId) return;
    clearResult();
    setRemoval("checking");
    try {
      setRemoval(await customers.dependencies(customerId));
    } catch (cause) {
      setRemoval(null);
      failed("Customer dependency check failed", cause);
    }
  };

  const deletePermanently = async () => {
    if (!customerId) return;
    setSaving(true);
    setError(null);
    try {
      await customers.deletePermanently(customerId);
      await documents.removeCustomerFiles(customerId);
      await navigate("/customers", { replace: true });
    } catch (cause) {
      setRemoval(null);
      failed("Customer deletion failed", cause);
    } finally {
      setSaving(false);
    }
  };

  const changeTrash = async (into: boolean) => {
    if (!customerId) return;
    setSaving(true);
    setError(null);
    try {
      const updated = into ? await customers.moveToTrash(customerId) : await customers.restoreFromTrash(customerId);
      setTrashedAt(updated.trashedAt);
      setRemoval(null);
      setSaved(true);
      // The record change stands even when its folder step fails; that failure is shown.
      if (into) await documents.removeCustomerFiles(customerId);
      else await documents.restoreCustomerFiles(customerId);
    } catch (cause) {
      failed("Customer Trash change failed", cause);
    } finally {
      setSaving(false);
    }
  };

  const checkSimilar = () => {
    void customers.similarNames(input.name, customerId).then(
      (matches) => {
        setSimilar(matches);
      },
      () => {
        setSimilar([]);
      },
    );
  };

  const compact = compactGstin(input.gstin);
  const derived = compact && inspectGstin(compact) === "ok" ? gstinStateCode(compact) : null;

  const addressFields = (key: "billingAddress" | "shippingAddress", legend: string) => {
    const address = input[key];
    const prefix = key;
    return (
      <fieldset className="grid gap-3 sm:grid-cols-2">
        <legend className="mb-3 text-[13px] font-semibold text-zinc-900 sm:col-span-2">{legend}</legend>
        <Field id={`${formId}-${prefix}-line1`} label={t("customers.fields.line1")} error={errorAt(`${prefix}.line1`)} className="sm:col-span-2">
          <input
            id={`${formId}-${prefix}-line1`}
            value={address.line1}
            onChange={(event) => {
              patchAddress(key, { line1: event.target.value });
            }}
            className={controlClass(Boolean(errorAt(`${prefix}.line1`)))}
            aria-invalid={Boolean(errorAt(`${prefix}.line1`))}
          />
        </Field>
        <Field id={`${formId}-${prefix}-line2`} label={t("customers.fields.line2")} error={errorAt(`${prefix}.line2`)}>
          <input
            id={`${formId}-${prefix}-line2`}
            value={address.line2}
            onChange={(event) => {
              patchAddress(key, { line2: event.target.value });
            }}
            className={controlClass(false)}
          />
        </Field>
        <Field id={`${formId}-${prefix}-line3`} label={t("customers.fields.line3")} error={errorAt(`${prefix}.line3`)}>
          <input
            id={`${formId}-${prefix}-line3`}
            value={address.line3}
            onChange={(event) => {
              patchAddress(key, { line3: event.target.value });
            }}
            className={controlClass(false)}
          />
        </Field>
        <Field id={`${formId}-${prefix}-city`} label={t("customers.fields.city")} error={errorAt(`${prefix}.city`)}>
          <input
            id={`${formId}-${prefix}-city`}
            value={address.city}
            onChange={(event) => {
              patchAddress(key, { city: event.target.value });
            }}
            className={controlClass(Boolean(errorAt(`${prefix}.city`)))}
          />
        </Field>
        <Field id={`${formId}-${prefix}-state`} label={t("customers.fields.state")} error={errorAt(`${prefix}.state`)}>
          <input
            id={`${formId}-${prefix}-state`}
            value={address.state}
            onChange={(event) => {
              patchAddress(key, { state: event.target.value });
            }}
            className={controlClass(Boolean(errorAt(`${prefix}.state`)))}
          />
        </Field>
        <Field id={`${formId}-${prefix}-code`} label={t("customers.fields.stateCode")} error={errorAt(`${prefix}.stateCode`)}>
          <select
            id={`${formId}-${prefix}-code`}
            value={address.stateCode}
            onChange={(event) => {
              onAddressState(key, event.target.value);
            }}
            className={controlClass(Boolean(errorAt(`${prefix}.stateCode`)))}
          >
            <StateOptions language={language} />
          </select>
        </Field>
        <Field id={`${formId}-${prefix}-pincode`} label={t("customers.fields.pincode")} error={errorAt(`${prefix}.pincode`)}>
          <input
            id={`${formId}-${prefix}-pincode`}
            value={address.pincode}
            onChange={(event) => {
              patchAddress(key, { pincode: event.target.value });
            }}
            inputMode="numeric"
            className={controlClass(Boolean(errorAt(`${prefix}.pincode`)))}
          />
        </Field>
        <Field id={`${formId}-${prefix}-country`} label={t("customers.fields.country")} error={errorAt(`${prefix}.country`)}>
          <input
            id={`${formId}-${prefix}-country`}
            value={address.country}
            onChange={(event) => {
              patchAddress(key, { country: event.target.value });
            }}
            className={controlClass(Boolean(errorAt(`${prefix}.country`)))}
          />
        </Field>
      </fieldset>
    );
  };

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
        <PageHeader title={t("customers.editTitle")} />
        <p role="alert" className="text-red-700">
          {error ? t(error.messageKey, error.params) : t("errors.customerNotFound")}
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
      <PageHeader
        title={customerId ? t("customers.editTitle") : t("customers.addTitle")}
        subtitle={customerId ? input.name : undefined}
      />

      <div className="flex flex-col gap-4">
        {possibleDuplicates && (
          <DuplicateWarning
            matches={possibleDuplicates}
            gstin={compact}
            onEdit={() => {
              setPossibleDuplicates(null);
            }}
            onCreateAnyway={() => {
              void save(true);
            }}
          />
        )}
        {duplicate && (
          <div role="alert" className="rounded-md border-2 border-red-400 bg-red-50 px-4 py-3 text-red-950">
            <p>{t(duplicate.messageKey, duplicate.params)}</p>
            <Link to={`/customers/${duplicate.existingId}`} className="mt-2 inline-block font-medium text-brand-700">
              {t("customers.openExisting")}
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
        {folderFailed && (
          <p className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-amber-950">{t("customers.folderFailed")}</p>
        )}
        {trashedAt !== null && (
          <div role="status" className="flex flex-wrap items-center gap-3 rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-amber-950">
            <p className="grow">{t("customers.removal.trashedBanner", { date: format.dateTime(trashedAt) })}</p>
            {isOwner && (
              <Button
                type="button"
                disabled={saving}
                onClick={() => {
                  void changeTrash(false);
                }}
              >
                {t("customers.removal.restore")}
              </Button>
            )}
          </div>
        )}

        <Panel title={t("customers.sections.basic")}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field id={`${formId}-name`} label={t("customers.fields.name")} error={errorAt("name")} className="sm:col-span-2">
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
              <div className="sm:col-span-2 rounded border border-zinc-200 bg-zinc-50 px-3 py-2 text-zinc-700">
                <p>{t("customers.similarName")}</p>
                <ul className="mt-1">
                  {similar.map((match) => (
                    <li key={match.id}>
                      <Link to={`/customers/${match.id}`} className="text-brand-700">
                        {match.name}
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <Field id={`${formId}-gstin`} label={t("customers.fields.gstin")} error={errorAt("gstin")}>
              <input
                id={`${formId}-gstin`}
                value={input.gstin}
                onChange={(event) => {
                  onGstin(event.target.value);
                }}
                className={`${controlClass(Boolean(errorAt("gstin")))} font-mono uppercase`}
                spellCheck={false}
              />
              {derived && (
                <p className="mt-1 text-zinc-500">{t("customers.fields.gstinState", { state: companyStateName(language, derived) })}</p>
              )}
            </Field>
            <Field id={`${formId}-pan`} label={t("customers.fields.pan")} error={errorAt("pan")}>
              <input
                id={`${formId}-pan`}
                value={input.pan}
                onChange={(event) => {
                  patch({ pan: event.target.value });
                }}
                className={`${controlClass(Boolean(errorAt("pan")))} font-mono uppercase`}
                spellCheck={false}
              />
            </Field>
            <Field id={`${formId}-udyam`} label={t("customers.fields.udyam")} error={errorAt("udyamNumber")}>
              <input
                id={`${formId}-udyam`}
                value={input.udyamNumber}
                onChange={(event) => {
                  patch({ udyamNumber: event.target.value });
                }}
                className={controlClass(Boolean(errorAt("udyamNumber")))}
                spellCheck={false}
              />
            </Field>
          </div>
          <p className="mt-3 text-zinc-500">{t("customers.fields.foreignHint")}</p>
          <div className="mt-2 grid grid-cols-2 gap-3">
            <Field id={`${formId}-foreignTaxLabel`} label={t("customers.fields.foreignTaxLabel")} error={errorAt("foreignTaxLabel")}>
              <input
                id={`${formId}-foreignTaxLabel`}
                value={input.foreignTaxLabel}
                onChange={(event) => {
                  patch({ foreignTaxLabel: event.target.value });
                }}
                className={controlClass(Boolean(errorAt("foreignTaxLabel")))}
                spellCheck={false}
              />
            </Field>
            <Field id={`${formId}-foreignTaxNumber`} label={t("customers.fields.foreignTaxNumber")} error={errorAt("foreignTaxNumber")}>
              <input
                id={`${formId}-foreignTaxNumber`}
                value={input.foreignTaxNumber}
                onChange={(event) => {
                  patch({ foreignTaxNumber: event.target.value });
                }}
                className={controlClass(Boolean(errorAt("foreignTaxNumber")))}
                spellCheck={false}
              />
            </Field>
            <Field id={`${formId}-exportDestination`} label={t("customers.fields.exportDestination")} error={errorAt("exportDestination")}>
              <input
                id={`${formId}-exportDestination`}
                value={input.exportDestination}
                onChange={(event) => {
                  patch({ exportDestination: event.target.value });
                }}
                className={controlClass(Boolean(errorAt("exportDestination")))}
                spellCheck={false}
              />
            </Field>
            <Field id={`${formId}-exportCurrencyNote`} label={t("customers.fields.exportCurrencyNote")} error={errorAt("exportCurrencyNote")}>
              <input
                id={`${formId}-exportCurrencyNote`}
                value={input.exportCurrencyNote}
                onChange={(event) => {
                  patch({ exportCurrencyNote: event.target.value });
                }}
                className={controlClass(Boolean(errorAt("exportCurrencyNote")))}
                spellCheck={false}
              />
            </Field>
          </div>
        </Panel>

        <Panel title={t("customers.sections.addresses")}>
          <div className="flex flex-col gap-5">
            {addressFields("billingAddress", t("customers.fields.billing"))}
            <label className="flex items-center gap-2 text-zinc-800">
              <input
                type="checkbox"
                checked={input.shippingSameAsBilling}
                onChange={(event) => {
                  patch({ shippingSameAsBilling: event.target.checked });
                }}
              />
              {t("customers.fields.shippingSame")}
            </label>
            {!input.shippingSameAsBilling && addressFields("shippingAddress", t("customers.fields.shipping"))}
          </div>
        </Panel>

        <Panel title={t("customers.sections.contact")}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field id={`${formId}-contact`} label={t("customers.fields.contactName")} error={errorAt("contactName")} className="sm:col-span-2">
              <input
                id={`${formId}-contact`}
                value={input.contactName}
                onChange={(event) => {
                  patch({ contactName: event.target.value });
                }}
                className={controlClass(Boolean(errorAt("contactName")))}
              />
            </Field>
            <Field id={`${formId}-phone`} label={t("customers.fields.phone")} error={errorAt("phone")}>
              <input
                id={`${formId}-phone`}
                value={input.phone}
                onChange={(event) => {
                  patch({ phone: event.target.value });
                }}
                className={controlClass(Boolean(errorAt("phone")))}
              />
            </Field>
            <Field id={`${formId}-email`} label={t("customers.fields.email")} error={errorAt("email")}>
              <input
                id={`${formId}-email`}
                value={input.email}
                onChange={(event) => {
                  patch({ email: event.target.value });
                }}
                className={controlClass(Boolean(errorAt("email")))}
              />
            </Field>
          </div>
        </Panel>

        <Panel title={t("customers.sections.aliases")} description={t("customers.fields.aliasHint")}>
          <div className="flex gap-2">
            <input
              aria-label={t("customers.fields.alias")}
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
              {t("customers.fields.addAlias")}
            </Button>
          </div>
          {errorAt("aliases") && <p className="mt-2 text-red-700">{errorAt("aliases")}</p>}
          <ul className="mt-3 flex flex-col gap-1">
            {input.aliases.map((alias) => (
              <li key={alias} className="flex items-center justify-between gap-3">
                <span>{alias}</span>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    clearResult();
                    setInput((current) => ({ ...current, aliases: current.aliases.filter((item) => item !== alias) }));
                  }}
                >
                  {t("customers.fields.removeAlias", { alias })}
                </Button>
              </li>
            ))}
          </ul>
        </Panel>

        <Panel title={t("customers.sections.notes")}>
          <Field id={`${formId}-notes`} label={t("customers.fields.notes")} error={errorAt("notes")}>
            <textarea
              id={`${formId}-notes`}
              value={input.notes}
              onChange={(event) => {
                patch({ notes: event.target.value });
              }}
              className="min-h-24 w-full rounded border border-zinc-300 bg-white px-2 py-1 outline-none"
            />
          </Field>
        </Panel>

        {customerId && <CustomerDocumentRegister customerId={customerId} />}

        {removal !== null && (
          <div role="alertdialog" aria-label={t("customers.removal.title", { name: input.name })} className="rounded-md border-2 border-red-300 bg-red-50 px-4 py-3 text-red-950">
            <p className="font-medium">{t("customers.removal.title", { name: input.name })}</p>
            {removal === "checking" ? (
              <p className="mt-1">{t("customers.removal.checking")}</p>
            ) : removal.documents === 0 && removal.evidence === 0 ? (
              <p className="mt-1">{t("customers.removal.permanentHelp", { name: input.name })}</p>
            ) : (
              <>
                <p className="mt-1">{t("errors.customerInUse", { name: input.name, documents: removal.documents, evidence: removal.evidence })}</p>
                <p className="mt-1">{t("customers.removal.trashHelp")}</p>
              </>
            )}
            <div className="mt-3 flex flex-wrap gap-2">
              {removal !== "checking" && removal.documents === 0 && removal.evidence === 0 && (
                <Button
                  type="button"
                  variant="primary"
                  disabled={saving}
                  onClick={() => {
                    void deletePermanently();
                  }}
                >
                  {t("customers.removal.confirmPermanent")}
                </Button>
              )}
              {removal !== "checking" && trashedAt === null && (
                <Button
                  type="button"
                  variant={removal.documents === 0 && removal.evidence === 0 ? "secondary" : "primary"}
                  disabled={saving}
                  onClick={() => {
                    void changeTrash(true);
                  }}
                >
                  {t("customers.removal.moveToTrash")}
                </Button>
              )}
              <Button
                type="button"
                onClick={() => {
                  setRemoval(null);
                }}
              >
                {t("common.cancel")}
              </Button>
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          {confirming ? (
            <>
              <p className="w-full text-zinc-700">
                {confirming === "deactivate" ? t("customers.deactivateHelp") : t("customers.reactivateHelp")}
              </p>
              <Button
                type="button"
                variant="primary"
                disabled={saving}
                onClick={() => {
                  void applyStatus();
                }}
              >
                {confirming === "deactivate" ? t("customers.confirmDeactivate") : t("customers.confirmReactivate")}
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
                to="/customers"
                className="inline-flex h-8 items-center rounded border border-zinc-300 bg-white px-3 text-[13px] font-medium text-zinc-800"
              >
                {t("common.cancel")}
              </Link>
              {customerId && (
                <Button
                  type="button"
                  onClick={() => {
                    setConfirming(active ? "deactivate" : "reactivate");
                  }}
                >
                  {active ? t("customers.deactivate") : t("customers.reactivate")}
                </Button>
              )}
              {customerId && isOwner && removal === null && (
                <Button
                  type="button"
                  onClick={() => {
                    void openRemoval();
                  }}
                >
                  {t("customers.removal.open")}
                </Button>
              )}
              {customerId && (
                <span className="text-zinc-500">
                  {t("customers.status")}: {active ? t("customers.active") : t("customers.inactive")}
                </span>
              )}
            </>
          )}
        </div>
      </div>
    </form>
  );
}
