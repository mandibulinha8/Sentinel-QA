import { describe, expect, it } from "vitest";
import { ValidationError } from "@sentinelqa/core";
import type { LocatorPolicy } from "@sentinelqa/elements";
import {
  createElementsRepository,
  createProjectsRepository,
  migrate,
  openDatabase,
  type ElementsRepository,
} from "./index.js";

const POLICY: LocatorPolicy = {
  enabledStrategies: ["testid", "role", "label", "id", "attribute", "css"],
  ambiguityPolicy: "flag",
  forbidFragile: true,
};

function fresh() {
  const db = openDatabase(":memory:");
  migrate(db);
  const projects = createProjectsRepository(db);
  const project = projects.create({ name: "P" });
  const elements = createElementsRepository(db, POLICY);
  return { db, project, elements };
}

const LOGIN_SUBMIT = {
  candidate: { strategy: "testid", value: "login-submit" },
  meta: { rank: 5 },
};

describe("elements repository", () => {
  it("creates elements with validated candidates and history", () => {
    const { project, elements } = fresh();
    const record = elements.create({
      projectId: project.id,
      logicalId: "login.submit",
      description: "Submit button",
      role: "button",
      accessibleName: "Sign in",
      attributes: { type: "submit" },
      candidates: [LOGIN_SUBMIT],
      structuralContext: { tag: "button", textContent: "Sign in" },
    });

    expect(record.id).toMatch(/^el_[0-9a-z]{24}$/);
    expect(record.logicalId).toBe("login.submit");
    expect(record.status).toBe("active");
    expect(record.candidates).toEqual([
      { candidate: { strategy: "testid", value: "login-submit" }, meta: { rank: 5 } },
    ]);
    expect(record.structuralContext).toEqual({ tag: "button", textContent: "Sign in" });

    const history = elements.history(record.id);
    expect(history).toHaveLength(1);
    expect(history[0]!.change.type).toBe("create");
  });

  it("fills default meta for candidates", () => {
    const { project, elements } = fresh();
    const record = elements.create({
      projectId: project.id,
      logicalId: "login.email",
      candidates: [{ candidate: { strategy: "label", value: { text: "Email" } } }],
    });
    expect(record.candidates[0]!.meta).toEqual({ rank: 0 });
  });

  it("enforces unique logical ids per project", () => {
    const { project, elements } = fresh();
    elements.create({ projectId: project.id, logicalId: "login.email" });
    expect(() => elements.create({ projectId: project.id, logicalId: "login.email" })).toThrow(/already exists/);
  });

  it("rejects invalid logical ids, candidates and statuses", () => {
    const { project, elements } = fresh();
    expect(() => elements.create({ projectId: project.id, logicalId: "not valid" })).toThrow(/Invalid element logical id/);
    expect(() =>
      elements.create({ projectId: project.id, logicalId: "x.y", candidates: [{ strategy: "vibes", value: 1 }] }),
    ).toThrow(ValidationError);
    expect(() =>
      elements.create({ projectId: project.id, logicalId: "x.z", candidates: "nope" as never }),
    ).toThrow(/must be an array/);
    expect(() => elements.create({ projectId: project.id, logicalId: "x.w", status: "broken" as never })).toThrow(
      ValidationError,
    );
  });

  it("rejects fragile candidates under policy and accepts them when relaxed", () => {
    const { project, elements } = fresh();
    expect(() =>
      elements.create({ projectId: project.id, logicalId: "list.item", candidates: [{ candidate: { strategy: "css", value: "li:nth-child(2)" } }] }),
    ).toThrow(/Fragile CSS candidate/);
    expect(() =>
      elements.create({ projectId: project.id, logicalId: "list.cls", candidates: [{ candidate: { strategy: "attribute", value: { attribute: "class", value: "btn" } } }] }),
    ).toThrow(/fragile/i);

    const relaxedDb = openDatabase(":memory:");
    migrate(relaxedDb);
    const relaxedProjects = createProjectsRepository(relaxedDb);
    const p = relaxedProjects.create({ name: "P" });
    const relaxed = createElementsRepository(relaxedDb, { ...POLICY, forbidFragile: false });
    const record = relaxed.create({
      projectId: p.id,
      logicalId: "list.item",
      candidates: [{ candidate: { strategy: "css", value: "li:nth-child(2)" } }],
    });
    expect(record.candidates).toHaveLength(1);
  });

  it("updates fields and records history with before/after", () => {
    const { project, elements } = fresh();
    const record = elements.create({ projectId: project.id, logicalId: "login.submit", candidates: [LOGIN_SUBMIT] });

    const updated = elements.update(record.id, {
      description: "Primary submit",
      candidates: [
        LOGIN_SUBMIT,
        { candidate: { strategy: "role", value: { role: "button", name: "Sign in" } }, meta: { rank: 3 } },
      ],
    });
    expect(updated?.description).toBe("Primary submit");
    expect(updated?.candidates).toHaveLength(2);

    const history = elements.history(record.id);
    expect(history).toHaveLength(2);
    const change = history[1]!.change as { type: string; changes: { candidates: { before: unknown[]; after: unknown[] } } };
    expect(change.type).toBe("update");
    expect(change.changes.candidates.before).toHaveLength(1);
    expect(change.changes.candidates.after).toHaveLength(2);

    // no-op update does not add history
    elements.update(record.id, { description: "Primary submit" });
    expect(elements.history(record.id)).toHaveLength(2);
    expect(elements.update("el_missing", { description: "x" })).toBeUndefined();
  });

  it("changes status with history and validation marks candidates", () => {
    const { project, elements } = fresh();
    const record = elements.create({ projectId: project.id, logicalId: "login.submit", candidates: [LOGIN_SUBMIT] });

    elements.setStatus(record.id, "ambiguous", "two candidates tie");
    expect(elements.get(record.id)?.status).toBe("ambiguous");

    const validated = elements.validateCandidate(record.id, { strategy: "testid", value: "login-submit" });
    expect(validated?.status).toBe("active");
    expect(validated?.candidates[0]!.meta.validatedAt).toBeTruthy();

    expect(() => elements.validateCandidate(record.id, { strategy: "id", value: "nope" })).toThrow(ValidationError);

    const history = elements.history(record.id);
    const types = history.map((entry) => entry.change.type);
    expect(types).toEqual(["create", "status", "validation"]);

    expect(elements.listByProject(project.id, { status: "active" })).toHaveLength(1);
    expect(elements.listByProject(project.id).map((e) => e.logicalId)).toEqual(["login.submit"]);
  });

  it("looks up by logical id and removes", () => {
    const { project, elements } = fresh();
    const record = elements.create({ projectId: project.id, logicalId: "checkout.confirm", candidates: [] });
    expect(elements.getByLogicalId(project.id, "checkout.confirm")?.id).toBe(record.id);
    expect(elements.getByLogicalId(project.id, "other")).toBeUndefined();
    expect(elements.remove(record.id)).toBe(true);
    expect(elements.get(record.id)).toBeUndefined();
    expect(elements.history(record.id)).toHaveLength(0); // cascade
  });
});