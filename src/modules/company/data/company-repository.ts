import { z } from "zod";
import { column, selectOptional, selectRows, type SqlExecutor, type SqlValue } from "@/core/database";
import { AppError } from "@/core/errors";
import { isGstStateCode, type GstStateCode } from "@/core/india";
import { isLogoMediaType } from "../domain/logo";
import {
  DOCUMENT_TYPES,
  DISPLAYED_DOCUMENT_TYPE,
  type BankAccount,
  type CompanyProfile,
  type DocumentText,
  type DocumentType,
  type NormalizedCompany,
  type PostalAddress,
} from "../domain/model";
import { ADDRESS_KINDS, LOGO_DISPLAYS, TERMS_PRESENTATIONS, logoCropSchema, logoPlacementSchema } from "../domain/model";

const companyRow = z.object({
  id: column.text(),
  legal_name: column.text(),
  trade_name: column.text().nullable(),
  gstin: column.text().nullable(),
  pan: column.text().nullable(),
  udyam_number: column.text().nullable(),
  state_code: column.text().nullable(),
  tagline: column.text().nullable(),
  show_legal_name: column.boolean(),
  signature_name: column.text().nullable(),
  signatory_name: column.text().nullable(),
  signatory_designation: column.text().nullable(),
  logo_media_type: column.text().nullable(),
  logo_data: column.text().nullable(),
  logo_mr_media_type: column.text().nullable(),
  logo_mr_data: column.text().nullable(),
  default_address_kind: z.enum(ADDRESS_KINDS).nullable(),
  logo_display: z.enum(LOGO_DISPLAYS),
  logo_height_mm: column.integer(),
  font_scale_percent: column.integer(),
  logo_placement_en: column.text().nullable(),
  logo_placement_mr: column.text().nullable(),
  description_scale_percent: column.integer(),
  info_gap_mm: column.integer(),
  logo_source_media_type: column.text().nullable(),
  logo_source_data: column.text().nullable(),
  logo_crop: column.text().nullable(),
  logo_mr_source_media_type: column.text().nullable(),
  logo_mr_source_data: column.text().nullable(),
  logo_mr_crop: column.text().nullable(),
  show_bank_details: column.boolean(),
  terms_presentation: z.enum(TERMS_PRESENTATIONS),
  created_at: column.timestamp(),
  updated_at: column.timestamp(),
});

const addressRow = z.object({
  kind: z.enum(["REGISTERED", "PLANT"]),
  line1: column.text(),
  line2: column.text().nullable(),
  line3: column.text().nullable(),
  city: column.text(),
  state: column.text(),
  state_code: column.text(),
  pincode: column.text(),
});

const contactRow = z.object({
  kind: z.enum(["PHONE", "EMAIL"]),
  value: column.text(),
});

const bankRow = z.object({
  bank_name: column.text(),
  branch: column.text().nullable(),
  account_name: column.text(),
  account_number: column.text(),
  ifsc: column.text(),
  is_default: column.boolean(),
});

const defaultsRow = z.object({
  document_type: z.enum(DOCUMENT_TYPES),
  terms: column.text().nullable(),
  terms_url: column.text().nullable(),
  declaration: column.text().nullable(),
  notes: column.text().nullable(),
  jurisdiction: column.text().nullable(),
});

export interface StoredAddress {
  id: string;
  address: PostalAddress;
}

export interface StoredBank {
  id: string;
  account: BankAccount;
}

export interface StoredContact {
  id: string;
  value: string;
}

export interface StoredDocumentText {
  id: string;
  documentType: DocumentType;
  text: DocumentText;
}

/** Child rows, already given ids by the service. Replaced as a set on every save. */
export interface CompanyDetails {
  registeredAddress: StoredAddress | null;
  plantAddress: StoredAddress | null;
  phone: StoredContact | null;
  phone2: StoredContact | null;
  email: StoredContact | null;
  bankAccount: StoredBank | null;
  documentTexts: readonly StoredDocumentText[];
}

export interface CompanyRepository {
  loadCurrent(): Promise<CompanyProfile | null>;
  insert(id: string, company: NormalizedCompany): Promise<void>;
  update(id: string, company: NormalizedCompany): Promise<void>;
  replaceDetails(companyId: string, details: CompanyDetails): Promise<void>;
}

function badRow(detail: string): AppError {
  return new AppError("DB_ROW_INVALID", "errors.databaseFailure", { detail });
}

function optionalStateCode(value: string | null): GstStateCode | null {
  if (value === null) return null;
  if (!isGstStateCode(value)) throw badRow(`companies.state_code: unknown GST state code.`);
  return value;
}

function requiredStateCode(value: string): GstStateCode {
  if (!isGstStateCode(value)) throw badRow("company_addresses.state_code: unknown GST state code.");
  return value;
}

function logoOf(mediaType: string | null, data: string | null): CompanyProfile["logo"] {
  if (mediaType === null && data === null) return null;
  if (mediaType === null || data === null || !isLogoMediaType(mediaType)) {
    throw badRow("companies.logo: media type and data must both be set, and the type must be known.");
  }
  return { mediaType, dataBase64: data };
}

function jsonOf<T>(schema: z.ZodType<T>, text: string | null): T | null {
  if (text === null) return null;
  try {
    const parsed = schema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Logo layout, description size and logo originals, in the column order used by insert and update. */
function layoutValues(company: NormalizedCompany): SqlValue[] {
  return [
    company.logoPlacementEn ? JSON.stringify(company.logoPlacementEn) : null,
    company.logoPlacementMr ? JSON.stringify(company.logoPlacementMr) : null,
    company.descriptionScalePercent,
    company.logoSource?.mediaType ?? null,
    company.logoSource?.dataBase64 ?? null,
    company.logoCrop ? JSON.stringify(company.logoCrop) : null,
    company.logoMrSource?.mediaType ?? null,
    company.logoMrSource?.dataBase64 ?? null,
    company.logoMrCrop ? JSON.stringify(company.logoMrCrop) : null,
    company.infoGapMm,
  ];
}

const COMPANY_COLUMNS = `id, legal_name, trade_name, gstin, pan, udyam_number, state_code, tagline,
  show_legal_name, signature_name, signatory_name, signatory_designation, logo_media_type, logo_data, logo_mr_media_type, logo_mr_data,
  default_address_kind, logo_display, logo_height_mm, font_scale_percent, show_bank_details, terms_presentation, created_at, updated_at,
  logo_placement_en, logo_placement_mr, description_scale_percent, logo_source_media_type, logo_source_data, logo_crop,
  logo_mr_source_media_type, logo_mr_source_data, logo_mr_crop, info_gap_mm`;

export function createCompanyRepository(db: SqlExecutor): CompanyRepository {
  return {
    async loadCurrent() {
      const row = await selectOptional(
        db,
        companyRow,
        `SELECT ${COMPANY_COLUMNS} FROM companies WHERE is_current = 1`,
      );
      if (!row) return null;

      const addresses = await selectRows(
        db,
        addressRow,
        `SELECT kind, line1, line2, line3, city, state, state_code, pincode
         FROM company_addresses WHERE company_id = ? ORDER BY sort_order`,
        [row.id],
      );
      const contacts = await selectRows(
        db,
        contactRow,
        "SELECT kind, value FROM company_contacts WHERE company_id = ? ORDER BY sort_order",
        [row.id],
      );
      const banks = await selectRows(
        db,
        bankRow,
        `SELECT bank_name, branch, account_name, account_number, ifsc, is_default
         FROM company_bank_accounts WHERE company_id = ? ORDER BY is_default DESC`,
        [row.id],
      );
      const defaults = await selectRows(
        db,
        defaultsRow,
        `SELECT document_type, terms, terms_url, declaration, notes, jurisdiction
         FROM company_document_defaults WHERE company_id = ?`,
        [row.id],
      );

      const address = (kind: "REGISTERED" | "PLANT"): PostalAddress | null => {
        const found = addresses.find((item) => item.kind === kind);
        if (!found) return null;
        return {
          line1: found.line1,
          line2: found.line2,
          line3: found.line3,
          city: found.city,
          state: found.state,
          stateCode: requiredStateCode(found.state_code),
          pincode: found.pincode,
        };
      };

      const phones = contacts.filter((item) => item.kind === "PHONE").map((item) => item.value);
      const textOf = (type: DocumentType) => defaults.find((item) => item.document_type === type);
      const text = textOf(DISPLAYED_DOCUMENT_TYPE) ?? defaults[0];
      const bank = banks.find((item) => item.is_default) ?? banks[0] ?? null;
      const media = row.logo_media_type;

      return {
        id: row.id,
        legalName: row.legal_name,
        tradeName: row.trade_name,
        gstin: row.gstin,
        pan: row.pan,
        udyamNumber: row.udyam_number,
        stateCode: optionalStateCode(row.state_code),
        tagline: row.tagline,
        showLegalName: row.show_legal_name,
        signatureName: row.signature_name,
        signatoryName: row.signatory_name,
        signatoryDesignation: row.signatory_designation,
        logo: logoOf(media, row.logo_data),
        logoMr: logoOf(row.logo_mr_media_type, row.logo_mr_data),
        logoDisplay: row.logo_display,
        logoHeightMm: row.logo_height_mm,
        fontScalePercent: row.font_scale_percent,
        logoPlacementEn: jsonOf(logoPlacementSchema, row.logo_placement_en),
        logoPlacementMr: jsonOf(logoPlacementSchema, row.logo_placement_mr),
        descriptionScalePercent: row.description_scale_percent,
        infoGapMm: row.info_gap_mm,
        logoSource: logoOf(row.logo_source_media_type, row.logo_source_data),
        logoMrSource: logoOf(row.logo_mr_source_media_type, row.logo_mr_source_data),
        logoCrop: jsonOf(logoCropSchema, row.logo_crop),
        logoMrCrop: jsonOf(logoCropSchema, row.logo_mr_crop),
        showBankDetails: row.show_bank_details,
        termsPresentation: row.terms_presentation,
        registeredAddress: address("REGISTERED"),
        plantAddress: address("PLANT"),
        defaultAddressKind: row.default_address_kind,
        phone: phones[0] ?? null,
        phone2: phones[1] ?? null,
        email: contacts.find((item) => item.kind === "EMAIL")?.value ?? null,
        bankAccount: bank
          ? {
              bankName: bank.bank_name,
              branch: bank.branch,
              accountName: bank.account_name,
              accountNumber: bank.account_number,
              ifsc: bank.ifsc,
            }
          : null,
        documentText: {
          declaration: text?.declaration ?? null,
          notes: text?.notes ?? null,
          jurisdiction: text?.jurisdiction ?? null,
        },
        termsByType: {
          QUOTATION: textOf("QUOTATION")?.terms ?? null,
          PROFORMA_INVOICE: textOf("PROFORMA_INVOICE")?.terms ?? null,
          TAX_INVOICE: textOf("TAX_INVOICE")?.terms ?? null,
        },
        termsUrlByType: {
          QUOTATION: textOf("QUOTATION")?.terms_url ?? null,
          PROFORMA_INVOICE: textOf("PROFORMA_INVOICE")?.terms_url ?? null,
          TAX_INVOICE: textOf("TAX_INVOICE")?.terms_url ?? null,
        },
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      };
    },

    async insert(id, company) {
      await db.execute(
        `INSERT INTO companies (
           id, legal_name, trade_name, gstin, pan, udyam_number, state_code, tagline,
           show_legal_name, signature_name,
           signatory_name, signatory_designation, logo_media_type, logo_data, logo_mr_media_type, logo_mr_data,
           default_address_kind, logo_display, logo_height_mm, font_scale_percent, show_bank_details, terms_presentation,
           logo_placement_en, logo_placement_mr, description_scale_percent, logo_source_media_type, logo_source_data, logo_crop,
           logo_mr_source_media_type, logo_mr_source_data, logo_mr_crop, info_gap_mm, is_current
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
        [
          id,
          company.legalName,
          company.tradeName,
          company.gstin,
          company.pan,
          company.udyamNumber,
          company.stateCode,
          company.tagline,
          company.showLegalName ? 1 : 0,
          company.signatureName,
          company.signatoryName,
          company.signatoryDesignation,
          company.logo?.mediaType ?? null,
          company.logo?.dataBase64 ?? null,
          company.logoMr?.mediaType ?? null,
          company.logoMr?.dataBase64 ?? null,
          company.defaultAddressKind,
          company.logoDisplay,
          company.logoHeightMm,
          company.fontScalePercent,
          company.showBankDetails ? 1 : 0,
          company.termsPresentation,
          ...layoutValues(company),
        ],
      );
    },

    async update(id, company) {
      await db.execute(
        `UPDATE companies SET
           legal_name = ?, trade_name = ?, gstin = ?, pan = ?, udyam_number = ?, state_code = ?, tagline = ?,
           show_legal_name = ?, signature_name = ?, signatory_name = ?, signatory_designation = ?, logo_media_type = ?, logo_data = ?,
           logo_mr_media_type = ?, logo_mr_data = ?, default_address_kind = ?,
           logo_display = ?, logo_height_mm = ?, font_scale_percent = ?, show_bank_details = ?,
           terms_presentation = ?, logo_placement_en = ?, logo_placement_mr = ?, description_scale_percent = ?,
           logo_source_media_type = ?, logo_source_data = ?, logo_crop = ?, logo_mr_source_media_type = ?, logo_mr_source_data = ?,
           logo_mr_crop = ?, info_gap_mm = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ? AND is_current = 1`,
        [
          company.legalName,
          company.tradeName,
          company.gstin,
          company.pan,
          company.udyamNumber,
          company.stateCode,
          company.tagline,
          company.showLegalName ? 1 : 0,
          company.signatureName,
          company.signatoryName,
          company.signatoryDesignation,
          company.logo?.mediaType ?? null,
          company.logo?.dataBase64 ?? null,
          company.logoMr?.mediaType ?? null,
          company.logoMr?.dataBase64 ?? null,
          company.defaultAddressKind,
          company.logoDisplay,
          company.logoHeightMm,
          company.fontScalePercent,
          company.showBankDetails ? 1 : 0,
          company.termsPresentation,
          ...layoutValues(company),
          id,
        ],
      );
    },

    async replaceDetails(companyId, details) {
      await db.execute("DELETE FROM company_addresses WHERE company_id = ?", [companyId]);
      await db.execute("DELETE FROM company_contacts WHERE company_id = ?", [companyId]);
      await db.execute("DELETE FROM company_bank_accounts WHERE company_id = ?", [companyId]);
      await db.execute("DELETE FROM company_document_defaults WHERE company_id = ?", [companyId]);

      const addresses: { id: string; kind: "REGISTERED" | "PLANT"; sort: number; address: PostalAddress }[] = [];
      if (details.registeredAddress) addresses.push({ ...details.registeredAddress, kind: "REGISTERED", sort: 0 });
      if (details.plantAddress) addresses.push({ ...details.plantAddress, kind: "PLANT", sort: 1 });
      for (const item of addresses) {
        await db.execute(
          `INSERT INTO company_addresses (
             id, company_id, kind, line1, line2, line3, city, state, state_code, pincode, sort_order
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            item.id,
            companyId,
            item.kind,
            item.address.line1,
            item.address.line2,
            item.address.line3,
            item.address.city,
            item.address.state,
            item.address.stateCode,
            item.address.pincode,
            item.sort,
          ],
        );
      }

      const contacts: { id: string; kind: "PHONE" | "EMAIL"; value: string; sort: number }[] = [];
      if (details.phone) contacts.push({ ...details.phone, kind: "PHONE", sort: 0 });
      if (details.email) contacts.push({ ...details.email, kind: "EMAIL", sort: 1 });
      if (details.phone2) contacts.push({ ...details.phone2, kind: "PHONE", sort: 2 });
      for (const item of contacts) {
        await db.execute(
          "INSERT INTO company_contacts (id, company_id, kind, value, sort_order) VALUES (?, ?, ?, ?, ?)",
          [item.id, companyId, item.kind, item.value, item.sort],
        );
      }

      if (details.bankAccount) {
        const account = details.bankAccount.account;
        await db.execute(
          `INSERT INTO company_bank_accounts (
             id, company_id, bank_name, branch, account_name, account_number, ifsc, is_default
           ) VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
          [
            details.bankAccount.id,
            companyId,
            account.bankName,
            account.branch,
            account.accountName,
            account.accountNumber,
            account.ifsc,
          ],
        );
      }

      for (const item of details.documentTexts) {
        await db.execute(
          `INSERT INTO company_document_defaults (
             id, company_id, document_type, terms, terms_url, declaration, notes, jurisdiction
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            item.id,
            companyId,
            item.documentType,
            item.text.terms,
            item.text.termsUrl,
            item.text.declaration,
            item.text.notes,
            item.text.jurisdiction,
          ],
        );
      }
    },
  };
}
