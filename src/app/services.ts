import type { SqlDatabase } from "@/core/database";
import type { AppPaths } from "@/core/platform";
import { createCompanyService, type CompanyService } from "@/modules/company";
import { createCustomerService, type CustomerService } from "@/modules/customers";
import { createProductService, type ProductService } from "@/modules/products";
import { createSettingsService, type SettingsService } from "@/modules/settings";

/** Composition root: the only place where concrete services are wired together. */
export interface AppServices {
  settings: SettingsService;
  company: CompanyService;
  customers: CustomerService;
  products: ProductService;
}

export function createServices(db: SqlDatabase): AppServices {
  return {
    settings: createSettingsService(db),
    company: createCompanyService(db),
    customers: createCustomerService(db),
    products: createProductService(db),
  };
}

/** Facts about this running installation, resolved once at startup. */
export interface RuntimeInfo {
  appVersion: string;
  schemaVersion: number;
  paths: AppPaths;
}
