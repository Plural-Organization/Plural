import { AlertTriangleIcon } from "lucide-react";
import { Component, type ReactNode } from "react";
import { Button } from "./ui/button";

// A bug in one session's view says so in place, instead of leaving the whole window blank.
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  override render() {
    if (this.state.error === null) return this.props.children;
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
        <AlertTriangleIcon className="size-6 text-warning" />
        <p className="text-sm font-medium">This view hit a bug.</p>
        <pre className="max-w-xl overflow-auto rounded-xl border bg-code px-3 py-2 text-left font-mono text-xs text-muted-foreground">{this.state.error.message}</pre>
        <Button size="sm" variant="outline" onClick={() => this.setState({ error: null })}>
          Try again
        </Button>
      </div>
    );
  }
}
