import { useEffect, useState } from "react";
import { AuthProvider, useAuth } from "./auth";
import { DashboardPage } from "./pages/DashboardPage";
import { LoginPage } from "./pages/LoginPage";
import { ProfilePage } from "./pages/ProfilePage";

type Route = "login" | "dashboard" | "profile";

function routeFromHash(): Route {
  const hash = window.location.hash.replace(/^#\/?/, "");
  if (hash === "login") return "login";
  if (hash === "profile") return "profile";
  return "dashboard";
}

function AppRoutes() {
  const { user, restoring } = useAuth();
  const [route, setRoute] = useState<Route>(routeFromHash);

  useEffect(() => {
    const onHashChange = (): void => setRoute(routeFromHash());
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  const navigate = (next: Route): void => {
    window.location.hash = `#/${next}`;
    setRoute(next);
  };

  // Route guard: keep hash and rendered route consistent with the session.
  useEffect(() => {
    if (route !== "login" && user === null) {
      navigate("login");
    } else if (route === "login" && user !== null) {
      navigate("dashboard");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route, user]);

  if (restoring) {
    return (
      <main data-testid="app.restoring" aria-busy="true">
        Restoring session…
      </main>
    );
  }

  // While a guard redirect is in flight, render nothing.
  if (route !== "login" && user === null) return null;
  if (route === "login" && user !== null) return null;

  if (route === "login") return <LoginPage onNavigate={navigate} />;
  if (route === "profile") return <ProfilePage onNavigate={navigate} />;
  return <DashboardPage onNavigate={navigate} />;
}

export function App() {
  return (
    <AuthProvider>
      <AppRoutes />
    </AuthProvider>
  );
}