import type { Customer, CustomerInput, FieldError, Role, SessionUser } from "./types";

/**
 * In-memory fake backend with simulated latency and deterministic seeds.
 *
 * KNOWN INTENTIONAL DEFECTS (see KNOWN_ISSUES.md — never feed this to AI
 * evaluation contexts): the duplicate-email check is case-sensitive even
 * though emails are stored lowercased on create.
 */

const LATENCY_MS = 250;

export class ApiFailure extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly fieldErrors: FieldError[] = [],
  ) {
    super(message);
    this.name = "ApiFailure";
  }
}

function delay(ms: number = LATENCY_MS): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface StoredUser extends SessionUser {
  password: string;
}

const USERS: StoredUser[] = [
  { email: "admin@reference.local", password: "Admin#123", name: "Ada Admin", role: "admin" },
  { email: "user@reference.local", password: "User#123", name: "Ursula User", role: "user" },
];

function seedCustomers(): Customer[] {
  return [
    { id: "cus_001", name: "Ada Lovelace", email: "ada@example.com", company: "Analytical Engines", status: "active", createdAt: "2026-01-05T09:00:00.000Z" },
    { id: "cus_002", name: "Grace Hopper", email: "grace@example.com", company: "COBOL Systems", status: "active", createdAt: "2026-01-06T09:00:00.000Z" },
    { id: "cus_003", name: "Alan Turing", email: "alan@example.com", company: "Bletchley Park", status: "inactive", createdAt: "2026-01-07T09:00:00.000Z" },
    { id: "cus_004", name: "Katherine Johnson", email: "katherine@example.com", company: "NASA Orbitals", status: "active", createdAt: "2026-01-08T09:00:00.000Z" },
    { id: "cus_005", name: "Linus Torvalds", email: "linus@example.com", company: "Kernel Labs", status: "inactive", createdAt: "2026-01-09T09:00:00.000Z" },
  ];
}

let customers: Customer[] = seedCustomers();
let nextCustomerId = 6;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function validateInput(input: CustomerInput, ignoreId?: string): FieldError[] {
  const errors: FieldError[] = [];
  const name = input.name.trim();
  const email = input.email.trim();
  const company = input.company.trim();

  if (name.length < 2) errors.push({ field: "name", message: "Name must have at least 2 characters" });
  if (!EMAIL_PATTERN.test(email)) errors.push({ field: "email", message: "Email is not valid" });
  // INTENTIONAL DEFECT: case-sensitive duplicate check (emails are stored lowercased).
  const duplicate = customers.some(
    (customer) => customer.email === email && customer.id !== ignoreId,
  );
  if (duplicate) errors.push({ field: "email", message: "Email is already registered" });
  if (company.length < 2) errors.push({ field: "company", message: "Company must have at least 2 characters" });
  if (input.status !== "active" && input.status !== "inactive") {
    errors.push({ field: "status", message: "Status must be active or inactive" });
  }
  return errors;
}

export const api = {
  /** Restores the whole in-memory store (used by tests between runs). */
  reset(): void {
    customers = seedCustomers();
    nextCustomerId = 6;
  },

  async login(email: string, password: string): Promise<SessionUser> {
    await delay();
    const normalized = email.trim().toLowerCase();
    if (!EMAIL_PATTERN.test(normalized)) {
      throw new ApiFailure("INVALID_EMAIL", "Email is not valid");
    }
    const user = USERS.find((candidate) => candidate.email === normalized && candidate.password === password);
    if (user === undefined) {
      throw new ApiFailure("INVALID_CREDENTIALS", "Invalid credentials");
    }
    const { password: _password, ...session } = user;
    void _password;
    return session;
  },

  async listCustomers(): Promise<Customer[]> {
    await delay();
    return customers.map((customer) => ({ ...customer }));
  },

  async getCustomer(id: string): Promise<Customer> {
    await delay();
    const customer = customers.find((candidate) => candidate.id === id);
    if (customer === undefined) throw new ApiFailure("NOT_FOUND", `Customer ${id} not found`);
    return { ...customer };
  },

  async createCustomer(input: CustomerInput, actorRole: Role): Promise<Customer> {
    await delay();
    const errors = validateInput(input);
    if (errors.length > 0) throw new ApiFailure("VALIDATION", "Customer data is not valid", errors);
    const customer: Customer = {
      id: `cus_${String(nextCustomerId++).padStart(3, "0")}`,
      name: input.name.trim(),
      email: input.email.trim().toLowerCase(),
      company: input.company.trim(),
      status: input.status,
      createdAt: new Date("2026-02-01T00:00:00.000Z").toISOString(),
    };
    customers = [...customers, customer];
    void actorRole; // any authenticated role may create
    return { ...customer };
  },

  async updateCustomer(id: string, input: CustomerInput): Promise<Customer> {
    await delay();
    const errors = validateInput(input, id);
    if (errors.length > 0) throw new ApiFailure("VALIDATION", "Customer data is not valid", errors);
    const index = customers.findIndex((customer) => customer.id === id);
    if (index === -1) throw new ApiFailure("NOT_FOUND", `Customer ${id} not found`);
    const updated: Customer = {
      ...customers[index]!,
      name: input.name.trim(),
      email: input.email.trim().toLowerCase(),
      company: input.company.trim(),
      status: input.status,
    };
    customers = customers.map((customer, i) => (i === index ? updated : customer));
    return { ...updated };
  },

  async deleteCustomer(id: string, actorRole: Role): Promise<void> {
    await delay();
    if (actorRole !== "admin") {
      throw new ApiFailure("FORBIDDEN", "Only admins can delete customers");
    }
    const exists = customers.some((customer) => customer.id === id);
    if (!exists) throw new ApiFailure("NOT_FOUND", `Customer ${id} not found`);
    customers = customers.filter((customer) => customer.id !== id);
  },
};