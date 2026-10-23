import { Suspense, lazy, useEffect, useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useServices } from "@/app/app-context";
import { Button } from "@/components/ui/Button";
import { PageHeader } from "@/components/ui/PageHeader";
import { Panel } from "@/components/ui/Panel";
import { toAppError, type AppError } from "@/core/errors";
import { GST_STATES, compactGstin, gstStateNameEn, gstinStateCode, inspectGstin, isGstStateCode } from "@/core/india";
import { logger } from "@/core/logging";
import { asLanguage, companyStateName } from "@/i18n";
import { LogoCropDialog } from "./LogoCropDialog";
import { LogoLayoutEditor, type LayoutLogo } from "./LogoLayoutEditor";
import { canvasCropper, type LogoCropper } from "./logo-crop";
import { MAX_LOGO_BYTES, type CompanyLogo, type LogoMediaType } from "../domain/logo";
import {
  ADDRESS_KINDS,
  DESCRIPTION_SCALE_PERCENT,
  INFO_GAP_MM,
  DOCUMENT_TYPES,
  FONT_SCALE_PERCENT,
  LOGO_DISPLAYS,
  LOGO_HEIGHT_MM,
  TERMS_PRESENTATIONS,
  emptyCompanyInput,
  profileToInput,
  type AddressInput,
  type CompanyInput,
  type DocumentType,
} from "../domain/model";
import { CompanyValidationError, type CompanyValidationCode, type FieldError } from "../domain/validation";

const controlClass = (invalid: boolean) =>
  `h-8 w-full rounded border bg-white px-2 outline-none ${invalid ? "border-red-600" : "border-zinc-300"}`;

function message(t: (key: `company.validation.${CompanyValidationCode}`) => string, code: CompanyValidationCode): string {
  switch (code) {
    case "required":
      return t("company.validation.required");
    case "tooLong":
      return t("company.validation.tooLong");
    case "gstin":
      return t("company.validation.gstin");
    case "gstinState":
      return t("company.validation.gstinState");
    case "pan":
      return t("company.validation.pan");
    case "panMismatch":
      return t("company.validation.panMismatch");
    case "udyam":
      return t("company.validation.udyam");
    case "stateCode":
      return t("company.validation.stateCode");
    case "pincode":
      return t("company.validation.pincode");
    case "email":
      return t("company.validation.email");
    case "phone":
      return t("company.validation.phone");
    case "ifsc":
      return t("company.validation.ifsc");
    case "accountNumber":
      return t("company.validation.accountNumber");
    case "logoType":
      return t("company.validation.logoType");
    case "logoSize":
      return t("company.validation.logoSize");
    case "logoContent":
      return t("company.validation.logoContent");
    case "range":
      return t("company.validation.range");
    case "termsUrl":
      return t("company.validation.termsUrl");
    default: {
      const exhaustive: never = code;
      return exhaustive;
    }
  }
}

function firstErrors(fields: readonly FieldError[]): ReadonlyMap<string, CompanyValidationCode> {
  const map = new Map<string, CompanyValidationCode>();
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
      <option value="">{t("company.fields.statePlaceholder")}</option>
      {GST_STATES.map((state) => (
        <option key={state.code} value={state.code}>
          {state.code} — {companyStateName(language, state.code)}
        </option>
      ))}
    </>
  );
}

/** `cropper` is replaceable for tests; the app crops on a canvas. */
const DesignerTab = lazy(() => import("@/modules/designer/ui/DesignerTab"));

type CompanyTab = "profile" | "designer";
const COMPANY_TABS: readonly CompanyTab[] = ["profile", "designer"];

export function CompanyPage({ cropper = canvasCropper }: { cropper?: LogoCropper } = {}) {
  const { t } = useTranslation();
  const tabsId = useId();
  const [tab, setTab] = useState<CompanyTab>("profile");
  return (
    <div>
      <div role="tablist" aria-label={t("company.tabs.label")} className="mx-auto mb-4 flex max-w-4xl gap-1 border-b border-zinc-200">
        {COMPANY_TABS.map((value) => (
          <button
            key={value}
            type="button"
            role="tab"
            id={`${tabsId}-tab-${value}`}
            aria-selected={tab === value}
            aria-controls={`${tabsId}-panel`}
            onClick={() => {
              setTab(value);
            }}
            className={`-mb-px rounded-t border px-3 py-1.5 ${
              tab === value ? "border-zinc-200 border-b-white bg-white font-medium text-zinc-900" : "border-transparent text-zinc-600"
            }`}
          >
            {t(`company.tabs.${value}`)}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`${tabsId}-panel`} aria-labelledby={`${tabsId}-tab-${tab}`}>
        {tab === "profile" ? (
          <CompanyProfileForm cropper={cropper} />
        ) : (
          <Suspense fallback={<p className="text-zinc-500">{t("designer.loading")}</p>}>
            <DesignerTab />
          </Suspense>
        )}
      </div>
    </div>
  );
}

function CompanyProfileForm({ cropper }: { cropper: LogoCropper }) {
  const { t, i18n } = useTranslation();
  const { company } = useServices();
  const language = asLanguage(i18n.resolvedLanguage);
  const formId = useId();
  const [input, setInput] = useState<CompanyInput>(emptyCompanyInput);
  const [existing, setExisting] = useState(false);
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
  const [loadError, setLoadError] = useState<AppError | null>(null);
  const [fieldErrors, setFieldErrors] = useState<ReadonlyMap<string, CompanyValidationCode>>(new Map());
  const [formError, setFormError] = useState<AppError | null>(null);
  const [logoProblem, setLogoProblem] = useState<CompanyValidationCode | null>(null);
  const [logoMrProblem, setLogoMrProblem] = useState<CompanyValidationCode | null>(null);
  const [pending, setPending] = useState(false);
  const [saved, setSaved] = useState(false);
  const [termsType, setTermsType] = useState<DocumentType>("QUOTATION");

  useEffect(() => {
    let cancelled = false;
    void company.current().then(
      (profile) => {
        if (cancelled) return;
        if (profile) {
          setInput(profileToInput(profile));
          setExisting(true);
        }
        setStatus("ready");
      },
      (cause: unknown) => {
        if (cancelled) return;
        setLoadError(toAppError(cause));
        setStatus("failed");
      },
    );
    return () => {
      cancelled = true;
    };
  }, [company]);

  const errorAt = (path: string) => {
    const code = fieldErrors.get(path);
    return code ? message(t, code) : undefined;
  };

  const patch = (partial: Partial<CompanyInput>) => {
    setSaved(false);
    setInput((current) => ({ ...current, ...partial }));
  };

  const patchAddress = (key: "registeredAddress" | "plantAddress", partial: Partial<AddressInput>) => {
    setSaved(false);
    setInput((current) => ({ ...current, [key]: { ...current[key], ...partial } }));
  };

  const onGstin = (value: string) => {
    setSaved(false);
    setInput((current) => {
      const next = { ...current, gstin: value };
      const compact = compactGstin(value);
      if (compact && inspectGstin(compact) === "ok") {
        const code = gstinStateCode(compact);
        const previous = compactGstin(current.gstin);
        const previousState = previous && inspectGstin(previous) === "ok" ? gstinStateCode(previous) : null;
        if (current.stateCode === "" || current.stateCode === previousState) next.stateCode = code;
      }
      return next;
    });
  };

  const onAddressState = (key: "registeredAddress" | "plantAddress", code: string) => {
    setSaved(false);
    setInput((current) => {
      const address = { ...current[key], stateCode: code };
      if (address.state.trim() === "" && isGstStateCode(code)) address.state = gstStateNameEn(code);
      return { ...current, [key]: address };
    });
  };

  const [cropping, setCropping] = useState<"logo" | "logoMr" | null>(null);
  const layoutLogos: LayoutLogo[] = [];
  if (input.logo) layoutLogos.push({ slot: "en", logo: input.logo, placement: input.logoPlacementEn });
  if (input.logoMr) layoutLogos.push({ slot: "mr", logo: input.logoMr, placement: input.logoPlacementMr });
  const cropPanel = (key: "logo" | "logoMr") => {
    const source = key === "logo" ? (input.logoSource ?? input.logo) : (input.logoMrSource ?? input.logoMr);
    if (cropping !== key || !source) return null;
    return (
      <LogoCropDialog
        title={t(key === "logo" ? "company.fields.cropTitle" : "company.fields.cropMrTitle")}
        source={source}
        initial={key === "logo" ? input.logoCrop : input.logoMrCrop}
        cropper={cropper}
        onCancel={() => {
          setCropping(null);
        }}
        onApply={(logo, crop) => {
          setSaved(false);
          setInput((current) =>
            key === "logo"
              ? { ...current, logo, logoSource: source, logoCrop: crop }
              : { ...current, logoMr: logo, logoMrSource: source, logoMrCrop: crop },
          );
          setCropping(null);
        }}
      />
    );
  };

  const onLogo = (file: File | undefined, key: "logo" | "logoMr" = "logo") => {
    setSaved(false);
    if (!file) return;
    const setProblem = key === "logo" ? setLogoProblem : setLogoMrProblem;
    if (file.size > MAX_LOGO_BYTES) {
      setProblem("logoSize");
      return;
    }
    if (file.type !== "image/png" && file.type !== "image/jpeg" && file.type !== "image/webp") {
      setProblem("logoType");
      return;
    }
    const mediaType: LogoMediaType = file.type;
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const marker = result.indexOf("base64,");
      if (marker < 0) {
        setProblem("logoContent");
        return;
      }
      const logo: CompanyLogo = { mediaType, dataBase64: result.slice(marker + "base64,".length) };
      setProblem(null);
      // The upload is the original; it prints as is until it is cropped.
      setInput((current) =>
        key === "logo"
          ? { ...current, logo, logoSource: logo, logoCrop: null }
          : { ...current, logoMr: logo, logoMrSource: logo, logoMrCrop: null },
      );
      setCropping(key);
    };
    reader.readAsDataURL(file);
  };

  const save = async () => {
    setPending(true);
    setFormError(null);
    setFieldErrors(new Map());
    try {
      const profile = await company.save(input);
      setInput(profileToInput(profile));
      setExisting(true);
      setLogoProblem(null);
      setSaved(true);
    } catch (cause) {
      if (cause instanceof CompanyValidationError) {
        setFieldErrors(firstErrors(cause.fields));
        setFormError(cause);
      } else {
        const error = toAppError(cause);
        logger.error("Could not save the company profile", { error });
        setFormError(error);
      }
    } finally {
      setPending(false);
    }
  };

  if (status === "loading") return <p className="text-zinc-500">{t("common.loading")}</p>;
  if (status === "failed" && loadError) {
    return <p className="text-red-700">{t(loadError.messageKey, loadError.params)}</p>;
  }

  const logoError = errorAt("logo") ?? (logoProblem ? message(t, logoProblem) : undefined);
  const logoMrError = errorAt("logoMr") ?? (logoMrProblem ? message(t, logoMrProblem) : undefined);

  return (
    <form
      className="mx-auto max-w-4xl"
      autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <PageHeader
        title={existing ? t("company.title") : t("company.titleSetup")}
        subtitle={existing ? t("company.subtitle") : t("company.subtitleSetup")}
        actions={
          <>
            {saved && (
              <span className="text-brand-700" role="status">
                {t("common.saved")}
              </span>
            )}
            <Button type="submit" variant="primary" disabled={pending}>
              {pending ? t("common.saving") : t("common.save")}
            </Button>
          </>
        }
      />

      <p className="mb-4 rounded-md border border-zinc-200 bg-white px-4 py-3 text-zinc-600">{t("company.snapshotNote")}</p>
      {formError && (
        <p className="mb-4 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-red-800" role="alert">
          {t(formError.messageKey, formError.params)}
        </p>
      )}

      <div className="space-y-4">
        <Panel title={t("company.sections.identity")} description={t("company.sections.identityHelp")}>
          <div className="grid grid-cols-2 gap-3">
            <Field id={`${formId}-legal`} label={t("company.fields.legalName")} error={errorAt("legalName")}>
              <input
                id={`${formId}-legal`}
                value={input.legalName}
                onChange={(event) => { patch({ legalName: event.target.value }); }}
                className={controlClass(Boolean(errorAt("legalName")))}
                aria-invalid={Boolean(errorAt("legalName"))}
              />
            </Field>
            <Field id={`${formId}-trade`} label={t("company.fields.tradeName")} error={errorAt("tradeName")}>
              <input
                id={`${formId}-trade`}
                value={input.tradeName}
                onChange={(event) => { patch({ tradeName: event.target.value }); }}
                className={controlClass(false)}
                aria-describedby={`${formId}-trade-hint`}
              />
              <p id={`${formId}-trade-hint`} className="mt-1 text-zinc-500">
                {t("company.fields.tradeNameHint")}
              </p>
            </Field>
            <div className="col-span-2">
              <label className="flex items-center gap-2 text-zinc-800">
                <input
                  type="checkbox"
                  checked={input.showLegalName}
                  onChange={(event) => { patch({ showLegalName: event.target.checked }); }}
                  aria-describedby={`${formId}-show-legal-hint`}
                />
                {t("company.fields.showLegalName")}
              </label>
              <p id={`${formId}-show-legal-hint`} className="mt-1 text-zinc-500">
                {t("company.fields.showLegalNameHint")}
              </p>
            </div>
            <Field id={`${formId}-tagline`} label={t("company.fields.tagline")} error={errorAt("tagline")} className="col-span-2">
              <input id={`${formId}-tagline`} value={input.tagline} onChange={(event) => { patch({ tagline: event.target.value }); }} className={controlClass(false)} />
            </Field>
            <Field id={`${formId}-gstin`} label={t("company.fields.gstin")} error={errorAt("gstin")}>
              <input
                id={`${formId}-gstin`}
                value={input.gstin}
                onChange={(event) => { onGstin(event.target.value); }}
                className={`${controlClass(Boolean(errorAt("gstin")))} font-mono uppercase`}
                spellCheck={false}
                aria-describedby={`${formId}-gstin-hint`}
              />
              <p id={`${formId}-gstin-hint`} className="mt-1 text-zinc-500">
                {t("company.fields.gstinHint")}
              </p>
            </Field>
            <Field id={`${formId}-state`} label={t("company.fields.stateCode")} error={errorAt("stateCode")}>
              <select
                id={`${formId}-state`}
                value={input.stateCode}
                onChange={(event) => { patch({ stateCode: event.target.value }); }}
                className={controlClass(Boolean(errorAt("stateCode")))}
              >
                <StateOptions language={language} />
              </select>
            </Field>
            <Field id={`${formId}-pan`} label={t("company.fields.pan")} error={errorAt("pan")}>
              <input id={`${formId}-pan`} value={input.pan} onChange={(event) => { patch({ pan: event.target.value }); }} className={`${controlClass(Boolean(errorAt("pan")))} font-mono uppercase`} spellCheck={false} />
            </Field>
            <Field id={`${formId}-udyam`} label={t("company.fields.udyam")} error={errorAt("udyamNumber")}>
              <input id={`${formId}-udyam`} value={input.udyamNumber} onChange={(event) => { patch({ udyamNumber: event.target.value }); }} className={`${controlClass(Boolean(errorAt("udyamNumber")))} font-mono uppercase`} spellCheck={false} />
            </Field>
          </div>
        </Panel>

        <div className="grid grid-cols-2 gap-4">
          <AddressPanel
            title={t("company.sections.registered")}
            prefix="registeredAddress"
            value={input.registeredAddress}
            errorAt={errorAt}
            onChange={(partial) => { patchAddress("registeredAddress", partial); }}
            onState={(code) => { onAddressState("registeredAddress", code); }}
            language={language}
            formId={`${formId}-reg`}
          />
          <AddressPanel
            title={t("company.sections.plant")}
            prefix="plantAddress"
            value={input.plantAddress}
            errorAt={errorAt}
            onChange={(partial) => { patchAddress("plantAddress", partial); }}
            onState={(code) => { onAddressState("plantAddress", code); }}
            language={language}
            formId={`${formId}-plant`}
          />
        </div>

        <Panel title={t("company.sections.addresses")} description={t("company.sections.addressesHelp")}>
          <Field id={`${formId}-default-address`} label={t("company.fields.defaultAddressKind")} error={errorAt("defaultAddressKind")}>
            <select
              id={`${formId}-default-address`}
              value={input.defaultAddressKind}
              onChange={(event) => { patch({ defaultAddressKind: event.target.value === "PLANT" ? "PLANT" : "REGISTERED" }); }}
              className={controlClass(false)}
            >
              {ADDRESS_KINDS.map((kind) => (
                <option key={kind} value={kind}>
                  {t(`company.fields.addressKinds.${kind}`)}
                </option>
              ))}
            </select>
          </Field>
        </Panel>

        <Panel title={t("company.sections.contact")}>
          <div className="grid grid-cols-2 gap-3">
            <Field id={`${formId}-phone`} label={t("company.fields.phone")} error={errorAt("phone")}>
              <input id={`${formId}-phone`} value={input.phone} onChange={(event) => { patch({ phone: event.target.value }); }} className={controlClass(Boolean(errorAt("phone")))} />
            </Field>
            <Field id={`${formId}-phone2`} label={t("company.fields.phone2")} error={errorAt("phone2")}>
              <input id={`${formId}-phone2`} value={input.phone2} onChange={(event) => { patch({ phone2: event.target.value }); }} className={controlClass(Boolean(errorAt("phone2")))} />
            </Field>
            <Field id={`${formId}-email`} label={t("company.fields.email")} error={errorAt("email")}>
              <input id={`${formId}-email`} type="email" value={input.email} onChange={(event) => { patch({ email: event.target.value }); }} className={controlClass(Boolean(errorAt("email")))} />
            </Field>
          </div>
        </Panel>

        <Panel title={t("company.sections.bank")} description={t("company.sections.bankHelp")}>
          <div className="grid grid-cols-2 gap-3">
            <div className="col-span-2">
              <label className="flex items-center gap-2 text-zinc-800">
                <input
                  type="checkbox"
                  checked={input.showBankDetails}
                  onChange={(event) => { patch({ showBankDetails: event.target.checked }); }}
                  aria-describedby={`${formId}-show-bank-hint`}
                />
                {t("company.fields.showBankDetails")}
              </label>
              <p id={`${formId}-show-bank-hint`} className="mt-1 text-zinc-500">
                {t("company.fields.showBankDetailsHint")}
              </p>
            </div>
            <Field id={`${formId}-bank`} label={t("company.fields.bankName")} error={errorAt("bank.bankName")}>
              <input id={`${formId}-bank`} value={input.bank.bankName} onChange={(event) => { patch({ bank: { ...input.bank, bankName: event.target.value } }); }} className={controlClass(Boolean(errorAt("bank.bankName")))} />
            </Field>
            <Field id={`${formId}-branch`} label={t("company.fields.branch")} error={errorAt("bank.branch")}>
              <input id={`${formId}-branch`} value={input.bank.branch} onChange={(event) => { patch({ bank: { ...input.bank, branch: event.target.value } }); }} className={controlClass(false)} />
            </Field>
            <Field id={`${formId}-account-name`} label={t("company.fields.accountName")} error={errorAt("bank.accountName")}>
              <input id={`${formId}-account-name`} value={input.bank.accountName} onChange={(event) => { patch({ bank: { ...input.bank, accountName: event.target.value } }); }} className={controlClass(Boolean(errorAt("bank.accountName")))} />
            </Field>
            <Field id={`${formId}-account-number`} label={t("company.fields.accountNumber")} error={errorAt("bank.accountNumber")}>
              <input id={`${formId}-account-number`} value={input.bank.accountNumber} onChange={(event) => { patch({ bank: { ...input.bank, accountNumber: event.target.value } }); }} className={`${controlClass(Boolean(errorAt("bank.accountNumber")))} font-mono`} inputMode="numeric" />
            </Field>
            <Field id={`${formId}-ifsc`} label={t("company.fields.ifsc")} error={errorAt("bank.ifsc")}>
              <input id={`${formId}-ifsc`} value={input.bank.ifsc} onChange={(event) => { patch({ bank: { ...input.bank, ifsc: event.target.value } }); }} className={`${controlClass(Boolean(errorAt("bank.ifsc")))} font-mono uppercase`} spellCheck={false} />
            </Field>
          </div>
        </Panel>

        <Panel title={t("company.sections.documents")} description={t("company.sections.documentsHelp")}>
          <div className="grid grid-cols-2 gap-3">
            <Field id={`${formId}-terms-presentation`} label={t("company.fields.termsPresentation")} error={errorAt("termsPresentation")} className="col-span-2">
              <select
                id={`${formId}-terms-presentation`}
                value={input.termsPresentation}
                onChange={(event) => {
                  const value = TERMS_PRESENTATIONS.find((option) => option === event.target.value);
                  if (value) patch({ termsPresentation: value });
                }}
                aria-describedby={`${formId}-terms-presentation-hint`}
                className={controlClass(false)}
              >
                {TERMS_PRESENTATIONS.map((option) => (
                  <option key={option} value={option}>
                    {t(`company.fields.termsPresentations.${option}`)}
                  </option>
                ))}
              </select>
              <p id={`${formId}-terms-presentation-hint`} className="mt-1 text-zinc-500">
                {t("company.fields.termsPresentationHint")}
              </p>
            </Field>
            <div className="col-span-2">
              <div role="tablist" aria-label={t("company.fields.termsTabs")} className="mb-2 flex gap-1 border-b border-zinc-200">
                {DOCUMENT_TYPES.map((type) => (
                  <button
                    key={type}
                    type="button"
                    role="tab"
                    id={`${formId}-terms-tab-${type}`}
                    aria-selected={termsType === type}
                    aria-controls={`${formId}-terms-panel`}
                    onClick={() => { setTermsType(type); }}
                    className={`-mb-px rounded-t border px-3 py-1.5 text-[13px] ${
                      termsType === type ? "border-zinc-200 border-b-white bg-white font-medium text-zinc-900" : "border-transparent text-zinc-600"
                    } ${errorAt(`termsByType.${type}`) || errorAt(`termsUrlByType.${type}`) ? "text-red-700" : ""}`}
                  >
                    {t(`company.termsTabs.${type}`)}
                  </button>
                ))}
              </div>
              <div role="tabpanel" id={`${formId}-terms-panel`} aria-labelledby={`${formId}-terms-tab-${termsType}`}>
                <Field id={`${formId}-terms`} label={t(`company.termsFor.${termsType}`)} error={errorAt(`termsByType.${termsType}`)}>
                  <textarea
                    id={`${formId}-terms`}
                    value={input.termsByType[termsType]}
                    onChange={(event) => { patch({ termsByType: { ...input.termsByType, [termsType]: event.target.value } }); }}
                    aria-describedby={`${formId}-terms-hint`}
                    className="min-h-32 w-full rounded border border-zinc-300 px-2 py-1.5"
                  />
                  <p id={`${formId}-terms-hint`} className="mt-1 text-zinc-500">
                    {t("company.fields.termsHint")}
                  </p>
                </Field>
                <Field id={`${formId}-terms-url`} label={t("company.fields.termsUrl")} error={errorAt(`termsUrlByType.${termsType}`)} className="mt-3">
                  <input
                    id={`${formId}-terms-url`}
                    type="url"
                    inputMode="url"
                    placeholder="https://"
                    value={input.termsUrlByType[termsType]}
                    onChange={(event) => { patch({ termsUrlByType: { ...input.termsUrlByType, [termsType]: event.target.value } }); }}
                    aria-describedby={`${formId}-terms-url-hint`}
                    className={controlClass(false)}
                  />
                  <p id={`${formId}-terms-url-hint`} className="mt-1 text-zinc-500">
                    {t("company.fields.termsUrlHint")}
                  </p>
                </Field>
              </div>
            </div>
            <Field id={`${formId}-declaration`} label={t("company.fields.declaration")} error={errorAt("declaration")} className="col-span-2">
              <textarea id={`${formId}-declaration`} value={input.declaration} onChange={(event) => { patch({ declaration: event.target.value }); }} className="min-h-20 w-full rounded border border-zinc-300 px-2 py-1.5" />
            </Field>
            <Field id={`${formId}-jurisdiction`} label={t("company.fields.jurisdiction")} error={errorAt("jurisdiction")}>
              <input id={`${formId}-jurisdiction`} value={input.jurisdiction} onChange={(event) => { patch({ jurisdiction: event.target.value }); }} className={controlClass(false)} />
            </Field>
            <Field id={`${formId}-notes`} label={t("company.fields.notes")} error={errorAt("notes")}>
              <input id={`${formId}-notes`} value={input.notes} onChange={(event) => { patch({ notes: event.target.value }); }} className={controlClass(false)} />
            </Field>
          </div>
        </Panel>

        <Panel title={t("company.sections.signature")} description={t("company.sections.signatureHelp")}>
          <div className="grid grid-cols-2 gap-3">
            <Field id={`${formId}-signature-name`} label={t("company.fields.signatureName")} error={errorAt("signatureName")} className="col-span-2">
              <input
                id={`${formId}-signature-name`}
                value={input.signatureName}
                onChange={(event) => { patch({ signatureName: event.target.value }); }}
                aria-describedby={`${formId}-signature-name-hint`}
                className={controlClass(Boolean(errorAt("signatureName")))}
              />
              <p id={`${formId}-signature-name-hint`} className="mt-1 text-zinc-500">
                {t("company.fields.signatureNameHint")}
              </p>
            </Field>
            <Field id={`${formId}-signatory`} label={t("company.fields.signatoryName")} error={errorAt("signatoryName")}>
              <input
                id={`${formId}-signatory`}
                value={input.signatoryName}
                onChange={(event) => { patch({ signatoryName: event.target.value }); }}
                aria-describedby={`${formId}-signatory-hint`}
                className={controlClass(Boolean(errorAt("signatoryName")))}
              />
              <p id={`${formId}-signatory-hint`} className="mt-1 text-zinc-500">
                {t("company.fields.signatoryNameHint")}
              </p>
            </Field>
            <Field id={`${formId}-designation`} label={t("company.fields.signatoryDesignation")} error={errorAt("signatoryDesignation")}>
              <input id={`${formId}-designation`} value={input.signatoryDesignation} onChange={(event) => { patch({ signatoryDesignation: event.target.value }); }} className={controlClass(false)} />
            </Field>
          </div>
        </Panel>

        <Panel title={t("company.sections.logo")} description={t("company.sections.logoHelp")}>
          <div className="flex items-start gap-4">
            {input.logo ? (
              <img
                src={`data:${input.logo.mediaType};base64,${input.logo.dataBase64}`}
                alt={t("company.fields.logoPreview")}
                className="h-16 max-w-40 rounded border border-zinc-200 bg-white object-contain p-1"
              />
            ) : (
              <div className="grid h-16 w-16 place-items-center rounded border border-dashed border-zinc-300 text-zinc-400">
                {t("company.fields.logoEmpty")}
              </div>
            )}
            <div className="min-w-0 flex-1">
              <Field id={`${formId}-logo`} label={t("company.fields.logo")} error={logoError}>
                <input
                  id={`${formId}-logo`}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={(event) => { onLogo(event.target.files?.[0]); }}
                  className="block w-full text-zinc-700 file:mr-3 file:h-8 file:rounded file:border-0 file:bg-zinc-100 file:px-3 file:text-[13px]"
                />
              </Field>
              {input.logo && (
                <Button className="mt-2" onClick={() => { patch({ logo: null, logoSource: null, logoCrop: null, logoPlacementEn: null }); }}>
                  {t("company.fields.logoRemove")}
                </Button>
              )}
              {input.logo && (
                <Button className="mt-2 ml-2" onClick={() => { setCropping("logo"); }}>
                  {t("company.fields.cropEdit")}
                </Button>
              )}
            </div>
          </div>
          {cropPanel("logo")}
        </Panel>

        <Panel title={t("company.sections.logoMr")} description={t("company.sections.logoMrHelp")}>
          <div className="flex items-start gap-4">
            {input.logoMr ? (
              <img
                src={`data:${input.logoMr.mediaType};base64,${input.logoMr.dataBase64}`}
                alt={t("company.fields.logoMrPreview")}
                className="h-16 max-w-40 rounded border border-zinc-200 bg-white object-contain p-1"
              />
            ) : (
              <div className="grid h-16 w-16 place-items-center rounded border border-dashed border-zinc-300 text-zinc-400">
                {t("company.fields.logoEmpty")}
              </div>
            )}
            <div className="min-w-0 flex-1">
              <Field id={`${formId}-logo-mr`} label={t("company.fields.logoMr")} error={logoMrError}>
                <input
                  id={`${formId}-logo-mr`}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={(event) => { onLogo(event.target.files?.[0], "logoMr"); }}
                  className="block w-full text-zinc-700 file:mr-3 file:h-8 file:rounded file:border-0 file:bg-zinc-100 file:px-3 file:text-[13px]"
                />
              </Field>
              {input.logoMr && (
                <Button className="mt-2" onClick={() => { patch({ logoMr: null, logoMrSource: null, logoMrCrop: null, logoPlacementMr: null }); }}>
                  {t("company.fields.logoMrRemove")}
                </Button>
              )}
              {input.logoMr && (
                <Button className="mt-2 ml-2" onClick={() => { setCropping("logoMr"); }}>
                  {t("company.fields.cropEdit")}
                </Button>
              )}
            </div>
          </div>
          {cropPanel("logoMr")}
        </Panel>

        {layoutLogos.length > 0 && (
          <Panel title={t("company.sections.logoLayout")} description={t("company.sections.logoLayoutHelp")}>
            <LogoLayoutEditor
              logos={layoutLogos}
              heightMm={input.logoHeightMm}
              onChange={(slot, placement) => {
                patch(slot === "en" ? { logoPlacementEn: placement } : { logoPlacementMr: placement });
              }}
              onReset={() => {
                patch({ logoPlacementEn: null, logoPlacementMr: null });
              }}
            />
          </Panel>
        )}

        <Panel title={t("company.sections.appearance")} description={t("company.sections.appearanceHelp")}>
          <div className="grid grid-cols-2 gap-3">
            <Field id={`${formId}-logo-display`} label={t("company.fields.logoDisplay")} error={errorAt("logoDisplay")} className="col-span-2">
              <select
                id={`${formId}-logo-display`}
                value={input.logoDisplay}
                onChange={(event) => {
                  const value = LOGO_DISPLAYS.find((option) => option === event.target.value);
                  if (value) patch({ logoDisplay: value });
                }}
                aria-describedby={`${formId}-logo-display-hint`}
                className={controlClass(false)}
              >
                {LOGO_DISPLAYS.map((option) => (
                  <option key={option} value={option}>
                    {t(`company.fields.logoDisplays.${option}`)}
                  </option>
                ))}
              </select>
              <p id={`${formId}-logo-display-hint`} className="mt-1 text-zinc-500">
                {t("company.fields.logoDisplayHint")}
              </p>
            </Field>
            <Field id={`${formId}-logo-height`} label={t("company.fields.logoHeight")} error={errorAt("logoHeightMm")}>
              <div className="flex items-center gap-3">
                <input
                  id={`${formId}-logo-height`}
                  type="range"
                  min={LOGO_HEIGHT_MM.min}
                  max={LOGO_HEIGHT_MM.max}
                  step={1}
                  value={input.logoHeightMm}
                  onChange={(event) => {
                    patch({ logoHeightMm: Number(event.target.value) });
                  }}
                  aria-describedby={`${formId}-logo-height-hint`}
                  aria-valuetext={t("company.fields.logoHeightValue", { value: input.logoHeightMm })}
                  className="grow"
                />
                <span aria-hidden className="w-14 text-right tabular-nums">
                  {t("company.fields.logoHeightValue", { value: input.logoHeightMm })}
                </span>
              </div>
              <p id={`${formId}-logo-height-hint`} className="mt-1 text-zinc-500">
                {t("company.fields.logoHeightHint", { min: LOGO_HEIGHT_MM.min, max: LOGO_HEIGHT_MM.max, value: LOGO_HEIGHT_MM.default })}
              </p>
            </Field>
            <Field id={`${formId}-font-scale`} label={t("company.fields.fontScale")} error={errorAt("fontScalePercent")}>
              <div className="flex items-center gap-3">
                <input
                  id={`${formId}-font-scale`}
                  type="range"
                  min={FONT_SCALE_PERCENT.min}
                  max={FONT_SCALE_PERCENT.max}
                  step={5}
                  value={input.fontScalePercent}
                  onChange={(event) => {
                    patch({ fontScalePercent: Number(event.target.value) });
                  }}
                  aria-describedby={`${formId}-font-scale-hint`}
                  aria-valuetext={t("company.fields.fontScaleValue", { value: input.fontScalePercent })}
                  className="grow"
                />
                <span aria-hidden className="w-14 text-right tabular-nums">
                  {t("company.fields.fontScaleValue", { value: input.fontScalePercent })}
                </span>
              </div>
              <p id={`${formId}-font-scale-hint`} className="mt-1 text-zinc-500">
                {t("company.fields.fontScaleHint", { min: FONT_SCALE_PERCENT.min, max: FONT_SCALE_PERCENT.max })}
              </p>
            </Field>
            <Field id={`${formId}-info-gap`} label={t("company.fields.infoGap")} error={errorAt("infoGapMm")}>
              <div className="flex items-center gap-3">
                <input
                  id={`${formId}-info-gap`}
                  type="range"
                  min={INFO_GAP_MM.min}
                  max={INFO_GAP_MM.max}
                  step={1}
                  value={input.infoGapMm}
                  onChange={(event) => {
                    patch({ infoGapMm: Number(event.target.value) });
                  }}
                  aria-describedby={`${formId}-info-gap-hint`}
                  aria-valuetext={t("company.fields.infoGapValue", { value: input.infoGapMm })}
                  className="grow"
                />
                <span aria-hidden className="w-14 text-right tabular-nums">
                  {t("company.fields.infoGapValue", { value: input.infoGapMm })}
                </span>
              </div>
              <p id={`${formId}-info-gap-hint`} className="mt-1 text-zinc-500">
                {t("company.fields.infoGapHint", { min: INFO_GAP_MM.min, max: INFO_GAP_MM.max })}
              </p>
            </Field>
            <Field id={`${formId}-description-scale`} label={t("company.fields.descriptionScale")} error={errorAt("descriptionScalePercent")}>
              <div className="flex items-center gap-3">
                <input
                  id={`${formId}-description-scale`}
                  type="range"
                  min={DESCRIPTION_SCALE_PERCENT.min}
                  max={DESCRIPTION_SCALE_PERCENT.max}
                  step={5}
                  value={input.descriptionScalePercent}
                  onChange={(event) => {
                    patch({ descriptionScalePercent: Number(event.target.value) });
                  }}
                  aria-describedby={`${formId}-description-scale-hint`}
                  aria-valuetext={t("company.fields.fontScaleValue", { value: input.descriptionScalePercent })}
                  className="grow"
                />
                <span aria-hidden className="w-14 text-right tabular-nums">
                  {t("company.fields.fontScaleValue", { value: input.descriptionScalePercent })}
                </span>
              </div>
              <p id={`${formId}-description-scale-hint`} className="mt-1 text-zinc-500">
                {t("company.fields.descriptionScaleHint", { min: DESCRIPTION_SCALE_PERCENT.min, max: DESCRIPTION_SCALE_PERCENT.max })}
              </p>
            </Field>
          </div>
        </Panel>
      </div>
    </form>
  );
}

function AddressPanel({
  title,
  prefix,
  value,
  errorAt,
  onChange,
  onState,
  language,
  formId,
}: {
  title: string;
  prefix: "registeredAddress" | "plantAddress";
  value: AddressInput;
  errorAt: (path: string) => string | undefined;
  onChange: (partial: Partial<AddressInput>) => void;
  onState: (code: string) => void;
  language: ReturnType<typeof asLanguage>;
  formId: string;
}) {
  const { t } = useTranslation();
  const line = (suffix: "line1" | "line2" | "line3", label: string) => (
    <Field id={`${formId}-${suffix}`} label={label} error={errorAt(`${prefix}.${suffix}`)}>
      <input
        id={`${formId}-${suffix}`}
        value={value[suffix]}
        onChange={(event) => { onChange({ [suffix]: event.target.value }); }}
        className={controlClass(Boolean(errorAt(`${prefix}.${suffix}`)))}
      />
    </Field>
  );
  return (
    <Panel title={title}>
      <div className="space-y-3">
        {line("line1", t("company.fields.line1"))}
        {line("line2", t("company.fields.line2"))}
        {line("line3", t("company.fields.line3"))}
        <Field id={`${formId}-city`} label={t("company.fields.city")} error={errorAt(`${prefix}.city`)}>
          <input id={`${formId}-city`} value={value.city} onChange={(event) => { onChange({ city: event.target.value }); }} className={controlClass(Boolean(errorAt(`${prefix}.city`)))} />
        </Field>
        <Field id={`${formId}-state-name`} label={t("company.fields.state")} error={errorAt(`${prefix}.state`)}>
          <input id={`${formId}-state-name`} value={value.state} onChange={(event) => { onChange({ state: event.target.value }); }} className={controlClass(Boolean(errorAt(`${prefix}.state`)))} />
        </Field>
        <Field id={`${formId}-code`} label={t("company.fields.stateCode")} error={errorAt(`${prefix}.stateCode`)}>
          <select id={`${formId}-code`} value={value.stateCode} onChange={(event) => { onState(event.target.value); }} className={controlClass(Boolean(errorAt(`${prefix}.stateCode`)))}>
            <StateOptions language={language} />
          </select>
        </Field>
        <Field id={`${formId}-pin`} label={t("company.fields.pincode")} error={errorAt(`${prefix}.pincode`)}>
          <input id={`${formId}-pin`} value={value.pincode} onChange={(event) => { onChange({ pincode: event.target.value }); }} className={`${controlClass(Boolean(errorAt(`${prefix}.pincode`)))} font-mono`} inputMode="numeric" />
        </Field>
      </div>
    </Panel>
  );
}
