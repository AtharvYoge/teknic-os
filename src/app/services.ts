import type { SqlDatabase } from "@/core/database";
import type { AppPaths, PurgeReport, PurgeRequest } from "@/core/platform";
import { createCompanyService, type CompanyService } from "@/modules/company";
import { createCustomerService, type CustomerService } from "@/modules/customers";
import { createDesignerService, type DesignerHost, type DesignerService } from "@/modules/designer";
import { createDocumentService, type DocumentService, type PdfRenderer } from "@/modules/documents";
import { createHistoricalService, type HistoricalService } from "@/modules/historical/services/historical-service";
import { createInventoryService, type InventoryService } from "@/modules/inventory";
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
  inventory: InventoryService;
  documents: DocumentService;
  historical: HistoricalService;
  /** Document Designer: designs, their images and the brand kit. */
  designer: DesignerService;
  /** Permanent Trash deletion and backups in the Rust host. Null outside the desktop app. */
  trashHost: TrashHost | null;
}

/** The one host routine for permanent deletion (Owner only, checked in Rust), and a backup before it. */
export interface TrashHost {
  purge(request: PurgeRequest): Promise<PurgeReport>;
  /** Writes a business backup into `destination`; resolves to the backup path. */
  backupNow(destination: string): Promise<string>;
}

/** `pdfRenderer` is the Rust host's Typst renderer in the app; tests use a fake or none. */
export function createServices(
  db: SqlDatabase,
  pdfRenderer?: PdfRenderer,
  access: Access = openAccess(),
  trashHost: TrashHost | null = null,
  designerHost: DesignerHost | null = null,
): AppServices {
  return {
    db,
    settings: createSettingsService(db, undefined, access),
    company: createCompanyService(db, undefined, undefined, undefined, access),
    customers: createCustomerService(db, undefined, undefined, undefined, access),
    products: createProductService(db, undefined, undefined, undefined, access),
    inventory: createInventoryService(db, access),
    documents: createDocumentService(db, { access }, pdfRenderer),
    historical: createHistoricalService(db, access),
    designer: createDesignerService(db, access, designerHost),
    trashHost,
  };
}

/** Facts about this running installation, resolved once at startup. */
export interface RuntimeInfo {
  appVersion: string;
  schemaVersion: number;
  paths: AppPaths;
}
