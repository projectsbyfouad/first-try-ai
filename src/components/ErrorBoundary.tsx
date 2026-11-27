import { Component, type ErrorInfo, type ReactNode } from "react";

type Props = { children: ReactNode };
type State = { failed: boolean };

/**
 * Contains render/lifecycle failures so a broken page does not blank the app.
 * Async request failures are handled by their owning page, where retry context
 * is still available and can be preserved.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("The app encountered a rendering error.", error, info.componentStack);
  }

  render() {
    if (this.state.failed) {
      return (
        <main className="flex h-full min-h-0 flex-col items-center justify-center gap-3 bg-paper px-6 text-center text-ink">
          <h1 className="font-serif text-2xl">Something went wrong</h1>
          <p role="alert" className="max-w-md text-sm text-ink-muted">
            This view could not be displayed. You can try rendering it again or reload the app.
          </p>
          <div className="flex gap-2">
            <button
              onClick={() => this.setState({ failed: false })}
              className="rounded-full border border-line px-4 py-2 text-sm hover:bg-paper-2"
            >
              Try again
            </button>
            <button
              onClick={() => window.location.reload()}
              className="rounded-full bg-indigo px-4 py-2 text-sm text-white hover:bg-indigo-deep"
            >
              Reload app
            </button>
          </div>
        </main>
      );
    }
    return this.props.children;
  }
}
