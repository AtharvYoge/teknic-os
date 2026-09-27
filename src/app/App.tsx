import { HashRouter, Navigate, Route, Routes } from "react-router";
import { DashboardPage } from "@/modules/dashboard/ui/DashboardPage";
import { SettingsPage } from "@/modules/settings/ui/SettingsPage";
import { AppContextProvider } from "./app-context";
import type { BootstrappedApp } from "./bootstrap";
import { AppShell } from "./layout/AppShell";
import { PLANNED_ITEMS } from "./navigation";
import { PlannedModulePage } from "./pages/PlannedModulePage";

/** Routed application. Hash routing: the desktop webview has no server to resolve deep paths. */
export function App({ app }: { app: BootstrappedApp }) {
  return (
    <AppContextProvider value={app}>
      <HashRouter>
        <Routes>
          <Route element={<AppShell />}>
            <Route index element={<DashboardPage />} />
            <Route path="settings" element={<SettingsPage />} />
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
