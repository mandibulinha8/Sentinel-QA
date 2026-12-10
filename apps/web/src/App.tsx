import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { BrowserRouter, Link, Route, Routes, useLocation } from "react-router-dom";
import { AiActivityPage } from "./pages/AiActivityPage";
import { BuildPage } from "./pages/BuildPage";
import { DashboardPage } from "./pages/DashboardPage";
import { DesignPage } from "./pages/DesignPage";
import { ExplorerPage } from "./pages/ExplorerPage";
import { JobDetailPage } from "./pages/JobDetailPage";
import { JobsPage } from "./pages/JobsPage";
import { KnowledgeGraphPage } from "./pages/KnowledgeGraphPage";
import { MaintenancePage } from "./pages/MaintenancePage";
import { ProjectsPage } from "./pages/ProjectsPage";
import { RecordingPage } from "./pages/RecordingPage";
import { RequirementsPage } from "./pages/RequirementsPage";
import { SettingsPage } from "./pages/SettingsPage";
import { TestCasesPage } from "./pages/TestCasesPage";
import { TestDetailPage } from "./pages/TestDetailPage";
import { TestsPage } from "./pages/TestsPage";

/**
 * App shell: routing + TanStack Query + a single SSE connection that keeps
 * job views live (ADR-0008/ADR-0012).
 */

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
      staleTime: 2000,
    },
  },
});

const NAV_ITEMS = [
  { to: "/dashboard", label: "Dashboard" },
  { to: "/projects", label: "Projects" },
  { to: "/explorer", label: "Explorer" },
  { to: "/record", label: "Recorder" },
  { to: "/design", label: "Designer" },
  { to: "/test-cases", label: "Test Cases" },
  { to: "/requirements", label: "Requirements" },
  { to: "/build", label: "Builder" },
  { to: "/tests", label: "Tests" },
  { to: "/graph", label: "Knowledge Graph" },
  { to: "/maintenance", label: "Maintenance" },
  { to: "/jobs", label: "Jobs" },
  { to: "/ai-activity", label: "AI Activity" },
  { to: "/settings", label: "Settings" },
] as const;

function LiveEventsBridge(): null {
  const client = useQueryClient();
  useEffect(() => {
    const source = new EventSource("/api/events");
    source.addEventListener("job-event", (event) => {
      try {
        const data = JSON.parse((event as MessageEvent).data) as { jobId?: string };
        void client.invalidateQueries({ queryKey: ["jobs"] });
        if (typeof data.jobId === "string") {
          void client.invalidateQueries({ queryKey: ["job", data.jobId] });
          void client.invalidateQueries({ queryKey: ["job-events", data.jobId] });
        }
      } catch {
        // Ignore malformed frames; the stream self-heals on reconnect.
      }
    });
    source.onerror = () => {
      // EventSource reconnects automatically.
    };
    return () => source.close();
  }, [client]);
  return null;
}

function Layout({ children }: { children: React.ReactNode }) {
  const location = useLocation();
  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark">S</span>
          <span className="brand-name">SentinelQA</span>
        </div>
        <nav aria-label="Main">
          {NAV_ITEMS.map((item) => (
            <Link key={item.to} to={item.to} className={location.pathname.startsWith(item.to) ? "nav-link active" : "nav-link"}>
              {item.label}
            </Link>
          ))}
        </nav>
        <div className="sidebar-footer">Phase 10 · product integration</div>
      </aside>
      <main className="content">{children}</main>
    </div>
  );
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <LiveEventsBridge />
        <Layout>
          <Routes>
            <Route path="/" element={<DashboardPage />} />
            <Route path="/dashboard" element={<DashboardPage />} />
            <Route path="/projects" element={<ProjectsPage />} />
            <Route path="/explorer" element={<ExplorerPage />} />
            <Route path="/record" element={<RecordingPage />} />
            <Route path="/design" element={<DesignPage />} />
            <Route path="/test-cases" element={<TestCasesPage />} />
            <Route path="/requirements" element={<RequirementsPage />} />
            <Route path="/build" element={<BuildPage />} />
            <Route path="/tests" element={<TestsPage />} />
            <Route path="/tests/:projectId/:testId" element={<TestDetailPage />} />
            <Route path="/graph" element={<KnowledgeGraphPage />} />
            <Route path="/maintenance" element={<MaintenancePage />} />
            <Route path="/jobs" element={<JobsPage />} />
            <Route path="/jobs/:id" element={<JobDetailPage />} />
            <Route path="/ai-activity" element={<AiActivityPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="*" element={<ProjectsPage />} />
          </Routes>
        </Layout>
      </BrowserRouter>
    </QueryClientProvider>
  );
}