import type { SqlDatabase } from "@/core/database";
import type { AppPaths } from "@/core/platform";
import { createCompanyService, type CompanyService } from "@/modules/company";
import { createCustomerService, type CustomerService } from "@/modules/customers";
import { createDocumentService, type DocumentService, type PdfRenderer } from "@/modules/documents";
import { createHistoricalService, type HistoricalService } from "@/modules/historical/services/historical-service";
import { createProductService, type ProductService } from "@/modules/products";
import { createSettingsService, type SettingsService } from "@/modules/settings";
import { openAccess, type Access } from "@/modules/identity/access";

/** Composition root: the only place where concrete services are wired together. */
export interface AppServices {
  db: SqlDatabase;
  settings: SettingsService;
  company: CompanyService;
  customers: CustomerService;
  products: ProductService;
  documents: DocumentService;
  historical: HistoricalService;
}

/** `pdfRenderer` is the Rust host's Typst renderer in the app; tests use a fake or none. */
export function createServices(db: SqlDatabase, pdfRenderer?: PdfRenderer, access: Access = openAccess()): AppServices {
  return {
    db,
    settings: createSettingsService(db, undefined, access),
    company: createCompanyService(db, undefined, undefined, undefined, access),
    customers: createCustomerService(db, undefined, undefined, undefined, access),
    products: createProductService(db, undefined, undefined, undefined, access),
    documents: createDocumentService(db, { access }, pdfRenderer),
    historical: createHistoricalService(db, access),
  };
}

/** Facts about this running installation, resolved once at startup. */
export interface RuntimeInfo {
  appVersion: string;
  schemaVersion: number;
  paths: AppPaths;
}
