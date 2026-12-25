import { AlertTriangleIcon } from "lucide-react";
import { Component, type ReactNode } from "react";
import { t } from "~/i18n";
import { track } from "~/lib/analytics";
import { openReport } from "~/state/bugReport";
import { remember } from "~/state/problems";
import { Button } from "./ui/button";

// A bug in one session's view says so in place, instead of leaving the whole window blank.
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  override componentDidCatch(error: Error) {
    remember(error.message, error);
    track("app_problem", { kind: "view" });
  }

  override render() {
    const { error } = this.state;
    if (error === null) return this.props.children;
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
        <AlertTriangleIcon className="size-6 text-warning" />
        <p className="text-sm font-medium">{t("This view hit a bug.")}</p>
        <pre className="max-w-xl overflow-auto rounded-xl border bg-code px-3 py-2 text-left font-mono text-xs text-muted-foreground">{error.message}</pre>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={() => this.setState({ error: null })}>
            {t("Try again")}
          </Button>
          <Button size="sm" onClick={() => openReport(error.message)}>
            {t("Report")}
          </Button>
        </div>
      </div>
    );
  }
}
