import { createContext, useContext, type ReactNode } from "react";
import type { AppServices, RuntimeInfo } from "./services";

interface AppContextValue {
  services: AppServices;
  runtime: RuntimeInfo;
}

const AppContext = createContext<AppContextValue | null>(null);

export function AppContextProvider({ value, children }: { value: AppContextValue; children: ReactNode }) {
  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

function useAppContext(): AppContextValue {
  const value = useContext(AppContext);
  if (!value) throw new Error("useAppContext must be used inside <AppContextProvider>.");
  return value;
}

export const useServices = (): AppServices => useAppContext().services;
export const useRuntime = (): RuntimeInfo => useAppContext().runtime;
