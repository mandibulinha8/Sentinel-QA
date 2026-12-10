import { useCallback, useEffect, useMemo, useState } from "react";
import { ApiFailure, api } from "../api";
import { useAuth } from "../auth";
import { CustomerModal } from "../components/CustomerModal";
import { CustomerTable } from "../components/CustomerTable";
import type { Customer, CustomerInput } from "../types";

interface DashboardPageProps {
  onNavigate: (route: "profile") => void;
}

type LoadState = "loading" | "ready" | "error";

export function DashboardPage({ onNavigate }: DashboardPageProps) {
  const { user, signOut } = useAuth();
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [loadState, setLoadState] = useState<LoadState>("loading");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "inactive">("all");
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Customer | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const reload = useCallback(async (): Promise<void> => {
    setLoadState("loading");
    setLoadError(null);
    try {
      const list = await api.listCustomers();
      setCustomers(list);
      setLoadState("ready");
    } catch (caught) {
      setLoadError(caught instanceof Error ? caught.message : "Unexpected error");
      setLoadState("error");
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    return customers.filter((customer) => {
      if (statusFilter !== "all" && customer.status !== statusFilter) return false;
      if (query.length === 0) return true;
      return (
        customer.name.toLowerCase().includes(query) ||
        customer.email.toLowerCase().includes(query) ||
        customer.company.toLowerCase().includes(query)
      );
    });
  }, [customers, search, statusFilter]);

  const handleCreate = async (input: CustomerInput): Promise<void> => {
    setActionError(null);
    setSuccessMessage(null);
    // Validation errors (ApiFailure) bubble up to the modal, which renders them.
    await api.createCustomer(input, user?.role ?? "user");
    setModalOpen(false);
    setEditing(null);
    setSuccessMessage("Customer created");
    await reload();
  };

  const handleUpdate = async (id: string, input: CustomerInput): Promise<void> => {
    setActionError(null);
    setSuccessMessage(null);
    await api.updateCustomer(id, input);
    setModalOpen(false);
    setEditing(null);
    setSuccessMessage("Customer updated");
    await reload();
  };

  const handleDelete = async (id: string): Promise<void> => {
    setActionError(null);
    setSuccessMessage(null);
    try {
      await api.deleteCustomer(id, user?.role ?? "user");
      setDeletingId(null);
      setSuccessMessage("Customer deleted");
      await reload();
    } catch (caught) {
      setDeletingId(null);
      setActionError(caught instanceof ApiFailure ? caught.message : "Unexpected error while deleting");
    }
  };

  return (
    <main className="page" data-testid="page.dashboard">
      <header className="topbar">
        <h1>Customers</h1>
        <nav aria-label="Main">
          <button type="button" data-testid="nav.profile" onClick={() => onNavigate("profile")}>
            Profile
          </button>
          <button type="button" data-testid="nav.logout" onClick={signOut}>
            Sign out
          </button>
        </nav>
        {user !== null && (
          <span className="session" data-testid="nav.session">
            {user.email} <span className={`badge badge-${user.role}`}>{user.role}</span>
          </span>
        )}
      </header>

      <div className="toolbar">
        <input
          type="search"
          placeholder="Search customers…"
          aria-label="Search customers"
          data-testid="customers.search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <label className="inline" htmlFor="customers-status-filter">
          Status
          <select
            id="customers-status-filter"
            data-testid="customers.statusFilter"
            value={statusFilter}
            onChange={(event) => setStatusFilter(event.target.value as "all" | "active" | "inactive")}
          >
            <option value="all">All</option>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
          </select>
        </label>
        <span className="spacer" />
        <span data-testid="customers.count">{filtered.length} customer(s)</span>
        <button
          type="button"
          data-testid="customers.add"
          onClick={() => {
            setEditing(null);
            setModalOpen(true);
          }}
        >
          Add customer
        </button>
      </div>

      {successMessage !== null && (
        <p role="status" className="success" data-testid="customers.success">
          {successMessage}
        </p>
      )}
      {actionError !== null && (
        <p role="alert" className="error" data-testid="customers.error">
          {actionError}
        </p>
      )}

      {loadState === "loading" && (
        <p data-testid="customers.loading" aria-busy="true">
          Loading customers…
        </p>
      )}
      {loadState === "error" && (
        <div data-testid="customers.load-error">
          <p role="alert" className="error">
            {loadError}
          </p>
          <button type="button" data-testid="customers.retry" onClick={() => void reload()}>
            Retry
          </button>
        </div>
      )}
      {loadState === "ready" && (
        <CustomerTable
          customers={filtered}
          canDelete={user?.role === "admin"}
          deletingId={deletingId}
          onRequestDelete={(id) => setDeletingId(id)}
          onCancelDelete={() => setDeletingId(null)}
          onConfirmDelete={(id) => void handleDelete(id)}
          onEdit={(customer) => {
            setEditing(customer);
            setModalOpen(true);
          }}
        />
      )}

      {modalOpen && user !== null && (
        <CustomerModal
          initial={editing}
          busy={false}
          onClose={() => {
            setModalOpen(false);
            setEditing(null);
          }}
          onSubmit={async (input) => {
            if (editing === null) {
              await handleCreate(input);
            } else {
              await handleUpdate(editing.id, input);
            }
          }}
        />
      )}
    </main>
  );
}