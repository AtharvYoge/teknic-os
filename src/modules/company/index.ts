export { createCompanyService } from "./application/company-service";
export type { CompanyClock, CompanyService } from "./application/company-service";
export { createCompanyRepository } from "./data/company-repository";
export type { CompanyRepository } from "./data/company-repository";
export {
  ADDRESS_KINDS,
  DISPLAYED_DOCUMENT_TYPE,
  DOCUMENT_TYPES,
  EMPTY_ADDRESS,
  EMPTY_BANK,
  DESCRIPTION_SCALE_PERCENT,
  INFO_GAP_MM,
  FONT_SCALE_PERCENT,
  LOGO_AREA_MM,
  defaultLogoPlacement,
  logoCropSchema,
  logoPlacementSchema,
  LOGO_DISPLAYS,
  LOGO_HEIGHT_MM,
  TERMS_PRESENTATIONS,
  companyAuditValue,
  emptyCompanyInput,
  issuerSnapshotSchema,
  profileToInput,
  resolveAddressKind,
  termsForEveryType,
  toIssuerSnapshot,
} from "./domain/model";
export type {
  AddressKind,
  CompanyInput,
  CompanyProfile,
  IssuerSnapshot,
  LogoDisplay,
  PostalAddress,
  TermsByType,
  TermsPresentation,
} from "./domain/model";
export { COMPANY_VALIDATION_CODES, CompanyValidationError, parseCompanyInput } from "./domain/validation";
export type { CompanyValidationCode, FieldError } from "./domain/validation";
export { MAX_LOGO_BYTES } from "./domain/logo";
export { TERMS_URL_MAX_LENGTH, isTermsUrl } from "./domain/terms-url";
export type { CompanyLogo, LogoMediaType } from "./domain/logo";
export type { LogoCrop, LogoPlacement } from "./domain/model";
