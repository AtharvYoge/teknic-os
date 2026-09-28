import { CircleAlert } from "lucide-react";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/Button";
import { logger } from "@/core/logging";

interface ErrorBoundaryProps {
  children: ReactNode;
  /** Where the crash happened, for the log ("screen", "app"). */
  scope: string;
}

interface ErrorBoundaryState {
  crashed: boolean;
}

/**
 * Catches rendering errors below it, logs them, and shows a localized recovery screen instead of
 * a blank window. The shell wraps each screen in its own boundary so navigation keeps working.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { crashed: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { crashed: true };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    logger.error("Rendering failed", { scope: this.props.scope, error, componentStack: info.componentStack });
  }

  private readonly reload = () => {
    this.setState({ crashed: false });
  };

  override render(): ReactNode {
    return this.state.crashed ? <CrashScreen onReload={this.reload} /> : this.props.children;
  }
}

function CrashScreen({ onReload }: { onReload: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="grid h-full place-items-center p-6">
      <div role="alert" className="w-full max-w-lg rounded-md border border-zinc-200 bg-white p-6">
        <div className="flex items-start gap-3">
          <CircleAlert className="mt-0.5 size-5 shrink-0 text-red-600" aria-hidden />
          <div className="min-w-0">
            <h1 className="text-base font-semibold text-zinc-900">{t("crash.title")}</h1>
            <p className="mt-2 text-zinc-700">{t("crash.body")}</p>
            <div className="mt-4 flex items-center gap-3">
              <Button variant="primary" onClick={onReload}>
                {t("crash.reload")}
              </Button>
              <a href="#/" onClick={onReload} className="font-medium text-brand-600 hover:text-brand-700">
                {t("crash.goToDashboard")}
              </a>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
