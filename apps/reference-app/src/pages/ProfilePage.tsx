import { useAuth } from "../auth";
import { SignaturePad } from "../components/SignaturePad";

interface ProfilePageProps {
  onNavigate: (route: "dashboard") => void;
}

/**
 * Profile page with an embedded same-origin iframe, used by the framework to
 * exercise cross-frame interactions.
 */
export function ProfilePage({ onNavigate }: ProfilePageProps) {
  const { user, signOut } = useAuth();

  return (
    <main className="page" data-testid="page.profile">
      <header className="topbar">
        <h1>Profile</h1>
        <nav aria-label="Main">
          <button type="button" data-testid="nav.dashboard" onClick={() => onNavigate("dashboard")}>
            Dashboard
          </button>
          <button type="button" data-testid="nav.logout" onClick={signOut}>
            Sign out
          </button>
        </nav>
      </header>

      {user !== null && (
        <dl className="profile" data-testid="profile.details">
          <dt>Name</dt>
          <dd data-testid="profile.name">{user.name}</dd>
          <dt>Email</dt>
          <dd data-testid="profile.email">{user.email}</dd>
          <dt>Role</dt>
          <dd data-testid="profile.role">{user.role}</dd>
        </dl>
      )}

      <section>
        <h2>Embedded frame demo</h2>
        <iframe
          title="Echo demo"
          src="/iframe-inner.html"
          data-testid="profile.iframe"
          className="frame"
        />
      </section>

      <SignaturePad />
    </main>
  );
}