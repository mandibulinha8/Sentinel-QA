export type Role = "admin" | "user";

export interface SessionUser {
  email: string;
  name: string;
  role: Role;
}

export type CustomerStatus = "active" | "inactive";

export interface Customer {
  id: string;
  name: string;
  email: string;
  company: string;
  status: CustomerStatus;
  createdAt: string;
}

export interface CustomerInput {
  name: string;
  email: string;
  company: string;
  status: CustomerStatus;
}

export interface FieldError {
  field: string;
  message: string;
}