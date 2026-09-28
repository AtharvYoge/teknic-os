import type { i18n } from "i18next";
import { useCallback, useEffect, useRef, useState } from "react";
import { I18nextProvider } from "react-i18next";
import { toAppError, type AppError } from "@/core/errors";
import { logger } from "@/core/logging";
import { App } from "./App";
import { bootstrap, type BootstrappedApp } from "./bootstrap";
import { ErrorBoundary } from "./ErrorBoundary";
import { SplashScreen, StartupErrorScreen } from "./StartupScreens";

type StartupState = { status: "starting" } | { status: "ready"; app: BootstrappedApp } | { status: "failed"; error: AppError };

export function Root({ i18n }: { i18n: i18n }) {
  const [state, setState] = useState<StartupState>({ status: "starting" });
  const [attempt, setAttempt] = useState(0);
  // Bootstrap must run once per attempt: two concurrent runs would share the single DB connection.
  const inFlight = useRef<{ attempt: number; promise: Promise<BootstrappedApp> } | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (inFlight.current?.attempt !== attempt) {
      inFlight.current = { attempt, promise: bootstrap(i18n) };
    }
    inFlight.current.promise.then(
      (app) => {
        if (!cancelled) setState({ status: "ready", app });
      },
      (cause: unknown) => {
        const error = toAppError(cause);
        logger.error("Startup failed", { error });
        if (!cancelled) setState({ status: "failed", error });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [i18n, attempt]);

  const retry = useCallback(() => {
    setState({ status: "starting" });
    setAttempt((n) => n + 1);
  }, []);

  return (
    <I18nextProvider i18n={i18n}>
      <ErrorBoundary scope="app">
        {state.status === "starting" && <SplashScreen />}
        {state.status === "failed" && <StartupErrorScreen error={state.error} onRetry={retry} />}
        {state.status === "ready" && <App app={state.app} />}
      </ErrorBoundary>
    </I18nextProvider>
  );
}
