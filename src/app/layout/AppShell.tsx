import { Outlet, useLocation } from "react-router";
import { ErrorBoundary } from "@/app/ErrorBoundary";
import { Sidebar } from "./Sidebar";
import { StatusBar } from "./StatusBar";
import { TopBar } from "./TopBar";

export function AppShell() {
  const { pathname } = useLocation();
  return (
    <div className="flex h-full">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar />
        <main className="flex-1 overflow-y-auto px-6 py-5">
          {/* Keyed by route: navigating away from a crashed screen recovers it. */}
          <ErrorBoundary key={pathname} scope="screen">
            <Outlet />
          </ErrorBoundary>
        </main>
        <StatusBar />
      </div>
    </div>
  );
}
