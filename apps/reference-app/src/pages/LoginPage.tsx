import { useState, type FormEvent } from "react";
import { ApiFailure } from "../api";
import { useAuth } from "../auth";

interface LoginPageProps {
  onNavigate: (route: "dashboard") => void;
}

export function LoginPage({ onNavigate }: LoginPageProps) {
  const { signIn } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await signIn(email, password);
      onNavigate("dashboard");
    } catch (caught) {
      if (caught instanceof ApiFailure) {
        setError(caught.message);
      } else {
        setError("Unexpected error while signing in");
      }
      setSubmitting(false);
    }
  };

  return (
    <main className="page" data-testid="page.login">
      <div className="card">
        <h1>Sign in</h1>
        <p className="muted">SentinelQA Reference App</p>
        <form onSubmit={handleSubmit} noValidate>
          <div className="field">
            <label htmlFor="login-email">Email</label>
            <input
              id="login-email"
              type="email"
              autoComplete="username"
              data-testid="login.email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              disabled={submitting}
            />
          </div>
          <div className="field">
            <label htmlFor="login-password">Password</label>
            <input
              id="login-password"
              type="password"
              autoComplete="current-password"
              data-testid="login.password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              disabled={submitting}
            />
          </div>
          {error !== null && (
            <p role="alert" className="error" data-testid="login.errorMessage">
              {error}
            </p>
          )}
          <button type="submit" data-testid="login.submit" disabled={submitting}>
            {submitting ? "Signing in…" : "Sign in"}
          </button>
        </form>
        <div className="hint" data-testid="login.demo-hint">
          <p>Demo accounts:</p>
          <p>
            <code>admin@reference.local / Admin#123</code> (admin)
          </p>
          <p>
            <code>user@reference.local / User#123</code> (user)
          </p>
        </div>
      </div>
    </main>
  );
}