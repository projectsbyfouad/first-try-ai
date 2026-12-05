import { IconLoader2 } from "@tabler/icons-react";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { BrandName } from "./BrandName";

type AuthStatus = { protected: boolean; authenticated: boolean };

// Query auth status before exposing app routes. When the deployment has no
// password configured, the server reports an authenticated session directly.
export function AuthGate({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    // The server owns the auth decision and cookie validation; the client only
    // displays the login form or the application based on that response.
    fetch("/api/auth/status")
      .then(async (response) => {
        if (!response.ok) throw new Error("Could not check password protection.");
        setStatus(await response.json());
      })
      .catch(() => setError("Can’t reach the app server. Check your connection and try again."));
  }, []);

  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!password || submitting) return;
    // Keep duplicate submits from racing and clear stale errors before trying
    // again; the HTTP-only session cookie is set by the server on success.
    setSubmitting(true);
    setError("");
    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not sign in.");
      setStatus({ protected: true, authenticated: true });
      setPassword("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not sign in.");
    } finally {
      setSubmitting(false);
    }
  }

  if (!status?.authenticated) {
    return (
      <main className="flex min-h-full items-center justify-center bg-paper px-4 py-10">
        <section className="w-full max-w-sm rounded-3xl border border-line bg-raised p-7 shadow-sm">
          <p className="font-serif text-3xl">
            <BrandName />
          </p>
          {status ? (
            <>
              <p className="mt-2 text-sm text-ink-muted">Enter the app password to continue.</p>
              <form className="mt-6 space-y-3" onSubmit={login}>
                <label className="block text-sm font-medium" htmlFor="app-password">
                  Password
                </label>
                <input
                  id="app-password"
                  type="password"
                  autoComplete="current-password"
                  autoFocus
                  required
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  className="w-full rounded-xl border border-line bg-paper px-3 py-2.5 text-sm outline-none focus:border-indigo"
                />
                {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
                <button
                  type="submit"
                  disabled={!password || submitting}
                  aria-busy={submitting}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-indigo px-4 py-2.5 text-sm font-medium text-white hover:bg-indigo-deep disabled:opacity-50"
                >
                  {submitting && <IconLoader2 size={16} stroke={1.75} className="animate-spin" />}
                  {submitting ? "Checking…" : "Continue"}
                </button>
              </form>
            </>
          ) : (
            <p role="status" className="mt-3 text-sm text-ink-muted">
              {error || "Checking app access…"}
            </p>
          )}
        </section>
      </main>
    );
  }

  return <>{children}</>;
}
