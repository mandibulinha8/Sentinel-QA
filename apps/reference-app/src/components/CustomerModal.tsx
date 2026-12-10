import { useEffect, useId, useState, type FormEvent } from "react";
import { ApiFailure } from "../api";
import type { Customer, CustomerInput, CustomerStatus, FieldError } from "../types";

interface CustomerModalProps {
  initial: Customer | null;
  busy: boolean;
  onClose: () => void;
  onSubmit: (input: CustomerInput) => Promise<void>;
}

const EMPTY_INPUT: CustomerInput = { name: "", email: "", company: "", status: "active" };

export function CustomerModal({ initial, busy, onClose, onSubmit }: CustomerModalProps) {
  const titleId = useId();
  const [input, setInput] = useState<CustomerInput>(
    initial === null
      ? EMPTY_INPUT
      : { name: initial.name, email: initial.email, company: initial.company, status: initial.status },
  );
  const [fieldErrors, setFieldErrors] = useState<FieldError[]>([]);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const errorFor = (field: string): string | undefined =>
    fieldErrors.find((error) => error.field === field)?.message;

  const handleSubmit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    setFieldErrors([]);
    setFormError(null);
    setSubmitting(true);
    try {
      await onSubmit(input);
    } catch (caught) {
      if (caught instanceof ApiFailure) {
        setFieldErrors(caught.fieldErrors);
        setFormError(caught.fieldErrors.length === 0 ? caught.message : null);
      } else {
        setFormError(caught instanceof Error ? caught.message : "Unexpected error");
      }
    } finally {
      setSubmitting(false);
    }
  };

  const disabled = submitting || busy;

  return (
    <div className="modal-backdrop" data-testid="customer-modal-backdrop">
      <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="modal" data-testid="customer-modal">
        <h2 id={titleId}>{initial === null ? "Add customer" : "Edit customer"}</h2>
        <button
          type="button"
          className="modal-close"
          aria-label="Close dialog"
          data-testid="customer-modal-close"
          onClick={onClose}
          disabled={disabled}
        >
          ×
        </button>
        <form onSubmit={handleSubmit} noValidate>
          <div className="field">
            <label htmlFor="customer-name">Name</label>
            <input
              id="customer-name"
              data-testid="customer-form.name"
              value={input.name}
              onChange={(event) => setInput({ ...input, name: event.target.value })}
              disabled={disabled}
            />
            {errorFor("name") !== undefined && (
              <p role="alert" className="error" data-testid="customer-form.error-name">
                {errorFor("name")}
              </p>
            )}
          </div>
          <div className="field">
            <label htmlFor="customer-email">Email</label>
            <input
              id="customer-email"
              type="email"
              data-testid="customer-form.email"
              value={input.email}
              onChange={(event) => setInput({ ...input, email: event.target.value })}
              disabled={disabled}
            />
            {errorFor("email") !== undefined && (
              <p role="alert" className="error" data-testid="customer-form.error-email">
                {errorFor("email")}
              </p>
            )}
          </div>
          <div className="field">
            <label htmlFor="customer-company">Company</label>
            <input
              id="customer-company"
              data-testid="customer-form.company"
              value={input.company}
              onChange={(event) => setInput({ ...input, company: event.target.value })}
              disabled={disabled}
            />
            {errorFor("company") !== undefined && (
              <p role="alert" className="error" data-testid="customer-form.error-company">
                {errorFor("company")}
              </p>
            )}
          </div>
          <div className="field">
            <label htmlFor="customer-status">Status</label>
            <select
              id="customer-status"
              data-testid="customer-form.status"
              value={input.status}
              onChange={(event) => setInput({ ...input, status: event.target.value as CustomerStatus })}
              disabled={disabled}
            >
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </select>
          </div>
          {formError !== null && (
            <p role="alert" className="error" data-testid="customer-form.errors">
              {formError}
            </p>
          )}
          <div className="modal-actions">
            <button type="button" data-testid="customer-form.cancel" onClick={onClose} disabled={disabled}>
              Cancel
            </button>
            <button type="submit" data-testid="customer-form.submit" disabled={disabled}>
              {submitting ? "Saving…" : initial === null ? "Create" : "Save"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}