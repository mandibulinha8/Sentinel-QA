import { describe, expect, it } from "vitest";
import { ConflictError, DecryptError } from "@sentinelqa/core";
import {
  CryptoBox,
  createCredentialsRepository,
  createEnvironmentsRepository,
  createProjectsRepository,
  createSettingsRepository,
  migrate,
  openDatabase,
} from "./index.js";

function freshDb() {
  const db = openDatabase(":memory:");
  migrate(db);
  return db;
}

describe("settings repository", () => {
  it("stores and retrieves JSON values", () => {
    const db = freshDb();
    const settings = createSettingsRepository(db);

    expect(settings.get("missing")).toBeUndefined();

    settings.set("ui.theme", { mode: "dark", density: "compact" });
    settings.set("counters.runs", 42);
    settings.set("list", [1, 2, 3]);

    expect(settings.get("ui.theme")).toEqual({ mode: "dark", density: "compact" });
    expect(settings.get<number>("counters.runs")).toBe(42);
    expect(settings.get("list")).toEqual([1, 2, 3]);

    // overwrite
    settings.set("ui.theme", { mode: "light" });
    expect(settings.get("ui.theme")).toEqual({ mode: "light" });

    expect(Object.keys(settings.all()).sort()).toEqual(["counters.runs", "list", "ui.theme"]);
    expect(settings.remove("ui.theme")).toBe(true);
    expect(settings.remove("ui.theme")).toBe(false);
  });
});

describe("projects repository", () => {
  it("performs full CRUD with generated ids and timestamps", () => {
    const db = freshDb();
    const projects = createProjectsRepository(db);

    const created = projects.create({ name: "ERPNext QA", description: "Benchmark app" });
    expect(created.id).toMatch(/^prj_[0-9a-z]{24}$/);
    expect(created.name).toBe("ERPNext QA");
    expect(created.createdAt).toMatch(/Z$/);
    expect(created.config).toEqual({});

    expect(projects.get(created.id)).toEqual(created);
    expect(projects.list()).toHaveLength(1);

    const updated = projects.update(created.id, { name: "ERPNext", config: { tiers: 2 } });
    expect(updated?.name).toBe("ERPNext");
    expect(updated?.config).toEqual({ tiers: 2 });
    expect(updated?.updatedAt >= created.updatedAt).toBe(true);

    expect(projects.update("prj_nonexistent", { name: "x" })).toBeUndefined();
    expect(projects.remove(created.id)).toBe(true);
    expect(projects.get(created.id)).toBeUndefined();
  });

  it("rejects empty names", () => {
    const db = freshDb();
    const projects = createProjectsRepository(db);
    expect(() => projects.create({ name: "   " })).toThrow(/must not be empty/);
  });

  it("cascades deletion to environments and credentials", () => {
    const db = freshDb();
    const projects = createProjectsRepository(db);
    const environments = createEnvironmentsRepository(db);
    const box = new CryptoBox("test-master-key-1234567890");
    const credentials = createCredentialsRepository(db, box);

    const project = projects.create({ name: "P" });
    const env = environments.create({ projectId: project.id, name: "staging", baseUrl: "http://localhost:8570" });
    credentials.create({ projectId: project.id, name: "admin", secret: "admin-pass", username: "Administrator" });

    expect(environments.listByProject(project.id)).toHaveLength(1);
    expect(credentials.listByProject(project.id)).toHaveLength(1);

    projects.remove(project.id);

    expect(environments.listByProject(project.id)).toHaveLength(0);
    expect(credentials.listByProject(project.id)).toHaveLength(0);
    expect(env.id).toBeTruthy();
  });
});

describe("environments repository", () => {
  it("enforces unique names per project", () => {
    const db = freshDb();
    const projects = createProjectsRepository(db);
    const environments = createEnvironmentsRepository(db);
    const project = projects.create({ name: "P" });
    const other = projects.create({ name: "Q" });

    environments.create({ projectId: project.id, name: "staging", baseUrl: "http://a" });
    expect(() =>
      environments.create({ projectId: project.id, name: "staging", baseUrl: "http://b" }),
    ).toThrow(ConflictError);

    // Same name in another project is fine.
    expect(
      environments.create({ projectId: other.id, name: "staging", baseUrl: "http://c" }).name,
    ).toBe("staging");
  });

  it("updates and lists by project", () => {
    const db = freshDb();
    const projects = createProjectsRepository(db);
    const environments = createEnvironmentsRepository(db);
    const project = projects.create({ name: "P" });

    environments.create({ projectId: project.id, name: "qa", baseUrl: "http://qa", auth: { type: "basic" } });
    const second = environments.create({ projectId: project.id, name: "beta", baseUrl: "http://beta" });

    const listed = environments.listByProject(project.id);
    expect(listed.map((e) => e.name)).toEqual(["beta", "qa"]); // ordered by name

    const updated = environments.update(second.id, { baseUrl: "http://beta2", auth: null });
    expect(updated?.baseUrl).toBe("http://beta2");
    expect(updated?.auth).toBeNull();
    expect(environments.update("env_missing", { name: "x" })).toBeUndefined();
    expect(environments.remove(second.id)).toBe(true);
  });
});

describe("credentials repository", () => {
  const box = new CryptoBox("test-master-key-1234567890");

  it("never exposes the plaintext secret in records or raw rows", () => {
    const db = freshDb();
    const projects = createProjectsRepository(db);
    const credentials = createCredentialsRepository(db, box);
    const project = projects.create({ name: "P" });

    const record = credentials.create({
      projectId: project.id,
      name: "qa-admin",
      username: "qa.admin",
      secret: "Sup3r-S3cr3t!",
      role: "Administrator",
    });

    expect(record).not.toHaveProperty("secret");
    expect(JSON.stringify(record)).not.toContain("Sup3r-S3cr3t");

    const rawRow = db
      .prepare("SELECT secret_encrypted FROM credentials WHERE id = ?")
      .get(record.id) as { secret_encrypted: string };
    expect(rawRow.secret_encrypted).not.toContain("Sup3r-S3cr3t");

    expect(credentials.revealSecret(record.id)).toBe("Sup3r-S3cr3t!");
  });

  it("fails to reveal with a different CryptoBox", () => {
    const db = freshDb();
    const projects = createProjectsRepository(db);
    const credentials = createCredentialsRepository(db, box);
    const project = projects.create({ name: "P" });
    const record = credentials.create({ projectId: project.id, name: "c", secret: "value" });

    const otherBox = new CryptoBox("other-master-key-9876543210");
    expect(() => otherBox.decrypt(JSON.parse(readSecret(db, record.id)))).toThrow(DecryptError);
  });

  it("updates secrets and enforces unique names", () => {
    const db = freshDb();
    const projects = createProjectsRepository(db);
    const credentials = createCredentialsRepository(db, box);
    const project = projects.create({ name: "P" });

    const record = credentials.create({ projectId: project.id, name: "user", secret: "old" });
    credentials.update(record.id, { secret: "new", username: "someone" });
    expect(credentials.revealSecret(record.id)).toBe("new");
    expect(credentials.get(record.id)?.username).toBe("someone");

    expect(() =>
      credentials.create({ projectId: project.id, name: "user", secret: "x" }),
    ).toThrow(ConflictError);

    expect(() => credentials.revealSecret("cred_missing")).toThrow(/not found/i);
    expect(credentials.remove(record.id)).toBe(true);
  });
});

function readSecret(db: ReturnType<typeof openDatabase>, id: string): string {
  const row = db
    .prepare("SELECT secret_encrypted FROM credentials WHERE id = ?")
    .get(id) as { secret_encrypted: string };
  return row.secret_encrypted;
}