import type { Customer } from "../types";

interface CustomerTableProps {
  customers: Customer[];
  canDelete: boolean;
  deletingId: string | null;
  onRequestDelete: (id: string) => void;
  onCancelDelete: () => void;
  onConfirmDelete: (id: string) => void;
  onEdit: (customer: Customer) => void;
}

export function CustomerTable({
  customers,
  canDelete,
  deletingId,
  onRequestDelete,
  onCancelDelete,
  onConfirmDelete,
  onEdit,
}: CustomerTableProps) {
  if (customers.length === 0) {
    return (
      <p data-testid="customers.empty" className="muted">
        No customers match the current filters.
      </p>
    );
  }

  return (
    <table data-testid="customers.table">
      <thead>
        <tr>
          <th scope="col">Name</th>
          <th scope="col">Email</th>
          <th scope="col">Company</th>
          <th scope="col">Status</th>
          <th scope="col">Actions</th>
        </tr>
      </thead>
      <tbody>
        {customers.map((customer) => {
          const isDeleting = deletingId === customer.id;
          return (
            <tr key={customer.id} data-testid="customer-row" data-customer-id={customer.id}>
              <td data-testid="customer-name">{customer.name}</td>
              <td data-testid="customer-email">{customer.email}</td>
              <td data-testid="customer-company">{customer.company}</td>
              <td>
                <span data-testid={`customer-status-${customer.status}`} className={`status status-${customer.status}`}>
                  {customer.status}
                </span>
              </td>
              <td>
                {isDeleting ? (
                  <span data-testid="customer-delete-confirm-group">
                    <button
                      type="button"
                      data-testid="customer-delete-confirm"
                      onClick={() => onConfirmDelete(customer.id)}
                    >
                      Confirm
                    </button>
                    <button type="button" data-testid="customer-delete-cancel" onClick={onCancelDelete}>
                      Cancel
                    </button>
                  </span>
                ) : (
                  <span>
                    <button type="button" data-testid="customer-edit" onClick={() => onEdit(customer)}>
                      Edit
                    </button>
                    {canDelete && (
                      <button
                        type="button"
                        data-testid="customer-delete"
                        onClick={() => onRequestDelete(customer.id)}
                      >
                        Delete
                      </button>
                    )}
                  </span>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}