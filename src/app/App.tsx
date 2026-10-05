import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { HashRouter, Navigate, Route, Routes } from "react-router";
import { toAppError, type AppError } from "@/core/errors";
import { CompanyPage } from "@/modules/company/ui/CompanyPage";
import { CopilotPage } from "@/modules/copilot/ui/CopilotPage";
import { CustomerFormPage } from "@/modules/customers/ui/CustomerFormPage";
import { CustomersPage } from "@/modules/customers/ui/CustomersPage";
import { DashboardPage } from "@/modules/dashboard/ui/DashboardPage";
import { HistoricalDocumentPage, HistoricalImportPage } from "@/modules/historical/ui/HistoricalPages";
import { DocumentPage } from "@/modules/documents/ui/DocumentPage";
import { DocumentsPage } from "@/modules/documents/ui/DocumentsPage";
import { ProductFormPage } from "@/modules/products/ui/ProductFormPage";
import { ProductsPage } from "@/modules/products/ui/ProductsPage";
import { BackupPage } from "@/modules/backup/ui/BackupPage";
import { SettingsPage } from "@/modules/settings/ui/SettingsPage";
import { AppContextProvider, useServices } from "./app-context";
import type { BootstrappedApp } from "./bootstrap";
import { AppShell } from "./layout/AppShell";
import { PLANNED_ITEMS } from "./navigation";
import { PlannedModulePage } from "./pages/PlannedModulePage";

/** First launch, with no company saved, opens the profile instead of an empty dashboard. */
function HomeRoute() {
  const { t } = useTranslation();
  const { company } = useServices();
  const [state, setState] = useState<"loading" | "ready" | "setup" | "failed">("loading");
  const [error, setError] = useState<AppError | null>(null);

  useEffect(() => {
    let cancelled = false;
    void company.current().then(
      (profile) => {
        if (!cancelled) setState(profile ? "ready" : "setup");
      },
      (cause: unknown) => {
        if (!cancelled) {
          setError(toAppError(cause));
          setState("failed");
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [company]);

  if (state === "loading") return <p className="text-zinc-500">{t("common.loading")}</p>;
  if (state === "failed" && error) return <p className="text-red-700">{t(error.messageKey, error.params)}</p>;
  if (state === "setup") return <Navigate to="/company" replace />;
  return <DashboardPage />;
}

/** Routed application. Hash routing: the desktop webview has no server to resolve deep paths. */
export function App({ app }: { app: BootstrappedApp }) {
  return (
    <AppContextProvider value={app}>
      <HashRouter>
        <Routes>
          <Route element={<AppShell />}>
            <Route index element={<HomeRoute />} />
            <Route path="company" element={<CompanyPage />} />
            <Route path="settings" element={<SettingsPage />} />
            <Route path="backup" element={<BackupPage />} />
            <Route path="customers" element={<CustomersPage />} />
            <Route path="customers/new" element={<CustomerFormPage />} />
            <Route path="customers/:customerId" element={<CustomerFormPage />} />
            <Route path="products" element={<ProductsPage />} />
            <Route path="products/new" element={<ProductFormPage />} />
            <Route path="products/:productId" element={<ProductFormPage />} />
            <Route path="documents" element={<DocumentsPage />} />
            <Route path="documents/new/:documentType" element={<DocumentPage />} />
            <Route path="documents/:documentId" element={<DocumentPage />} />
            <Route path="copilot" element={<CopilotPage />} />
            <Route path="vault" element={<HistoricalImportPage />} />
            <Route path="vault/:documentId" element={<HistoricalDocumentPage />} />
            {PLANNED_ITEMS.map((item) => (
              <Route key={item.id} path={item.path.slice(1)} element={<PlannedModulePage id={item.id} icon={item.icon} />} />
            ))}
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </HashRouter>
    </AppContextProvider>
  );
}
