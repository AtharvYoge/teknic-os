import type { SqlDatabase, SqlExecutor } from "@/core/database";
import { AppError } from "@/core/errors";
import { createUlid } from "@/core/ids";
import { recordAudit, type NewAuditRecord } from "@/modules/audit";
import { openAccess, type Access } from "@/modules/identity/access";
import { createCompanyRepository, type CompanyDetails, type CompanyRepository } from "../data/company-repository";
import {
  DOCUMENT_TYPES,
  companyAuditValue,
  toIssuerSnapshot,
  type CompanyInput,
  type CompanyProfile,
  type IssuerSnapshot,
  type NormalizedCompany,
} from "../domain/model";
import { parseCompanyInput } from "../domain/validation";

export interface CompanyService {
  /** The one current company, or null on a new installation. Consistent read. */
  current(): Promise<CompanyProfile | null>;
  /**
   * Creates the company, or replaces the current profile. Child rows are rewritten in the same
   * transaction as the audit row. Validation runs before the transaction, so a bad form writes nothing.
   */
  save(input: CompanyInput): Promise<CompanyProfile>;
  /**
   * Detached copy of the current profile for a document that is about to be finalized.
   * The caller stores this on the document version. It is not a live view of the tables.
   */
  issuerSnapshot(): Promise<IssuerSnapshot | null>;
}

export interface CompanyClock {
  ulid: () => string;
  now: () => string;
}

const defaultClock = (): CompanyClock => ({
  ulid: () => createUlid(),
  now: () => new Date().toISOString(),
});

function detailsOf(company: NormalizedCompany, ulid: () => string): CompanyDetails {
  return {
    registeredAddress: company.registeredAddress ? { id: ulid(), address: company.registeredAddress } : null,
    plantAddress: company.plantAddress ? { id: ulid(), address: company.plantAddress } : null,
    phone: company.phone ? { id: ulid(), value: company.phone } : null,
    phone2: company.phone2 ? { id: ulid(), value: company.phone2 } : null,
    email: company.email ? { id: ulid(), value: company.email } : null,
    bankAccount: company.bankAccount ? { id: ulid(), account: company.bankAccount } : null,
    documentTexts: DOCUMENT_TYPES.map((documentType) => ({
      id: ulid(),
      documentType,
      text: { ...company.documentText, terms: company.termsByType[documentType], termsUrl: company.termsUrlByType[documentType] },
    })),
  };
}

export function createCompanyService(
  db: SqlDatabase,
  repositoryFor: (executor: SqlExecutor) => CompanyRepository = createCompanyRepository,
  audit: (tx: SqlExecutor, record: NewAuditRecord) => Promise<void> = recordAudit,
  clock: CompanyClock = defaultClock(),
  access: Access = openAccess(),
): CompanyService {
  const load = (tx: SqlExecutor) => repositoryFor(tx).loadCurrent();

  return {
    current: () => db.transaction(load, { label: "company.current" }),

    async save(input) {
      const actor = await access.allow("company.write");
      const normalized = parseCompanyInput(input);
      return db.transaction(
        async (tx) => {
          const repository = repositoryFor(tx);
          const existing = await repository.loadCurrent();
          const id = existing?.id ?? clock.ulid();
          if (existing) await repository.update(id, normalized);
          else await repository.insert(id, normalized);
          await repository.replaceDetails(id, detailsOf(normalized, clock.ulid));

          const saved = await repository.loadCurrent();
          if (!saved) {
            throw new AppError("DB_FAILURE", "errors.databaseFailure", {
              detail: "Company profile was not readable after it was saved.",
            });
          }
          await audit(tx, {
            id: clock.ulid(),
            userId: actor?.id ?? null,
            actorName: actor?.displayName ?? null,
            action: existing ? "company.updated" : "company.created",
            entityType: "company",
            entityId: id,
            summary: existing ? "Updated company profile" : "Created company profile",
            oldValue: existing ? JSON.stringify(companyAuditValue(existing)) : null,
            newValue: JSON.stringify(companyAuditValue(saved)),
          });
          return saved;
        },
        { label: "company.save" },
      );
    },

    async issuerSnapshot() {
      const profile = await db.transaction(load, { label: "company.snapshot" });
      return profile ? toIssuerSnapshot(profile, clock.now()) : null;
    },
  };
}
