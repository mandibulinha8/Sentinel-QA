import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { ConflictError, ValidationError, newId, nowIso } from "@sentinelqa/core";
import {
  assertValidLogicalId,
  detectFragile,
  locatedCandidateSchema,
  structuralContextSchema,
  type LocatedCandidate,
  type LocatorCandidate,
  type LocatorPolicy,
  type StructuralContext,
} from "@sentinelqa/elements";
import { isUniqueConstraintError } from "./_util.js";

/**
 * Element Registry persistence (ADR-0006).
 *
 * Candidates are validated (schema + fragile-selector policy) at write time.
 * Every mutation is recorded in element_history. Runtime resolution itself is
 * pure logic in @sentinelqa/elements (policy.resolveLocator).
 */

export const ELEMENT_STATUSES = ["active", "ambiguous", "stale", "retired"] as const;
export type ElementStatus = (typeof ELEMENT_STATUSES)[number];

export interface ElementRecord {
  id: string;
  projectId: string;
  logicalId: string;
  pageNodeId: string | null;
  description: string | null;
  role: string | null;
  accessibleName: string | null;
  structuralContext: StructuralContext | null;
  attributes: Record<string, string>;
  candidates: LocatedCandidate[];
  status: ElementStatus;
  createdAt: string;
  updatedAt: string;
}

export interface CreateElementInput {
  projectId: string;
  logicalId: string;
  description?: string | null;
  role?: string | null;
  accessibleName?: string | null;
  pageNodeId?: string | null;
  structuralContext?: StructuralContext | null;
  attributes?: Record<string, string>;
  /** Located candidates ({ candidate, meta }); meta is optional per entry. */
  candidates?: unknown;
  status?: ElementStatus;
}

export interface UpdateElementInput {
  description?: string | null;
  role?: string | null;
  accessibleName?: string | null;
  pageNodeId?: string | null;
  structuralContext?: StructuralContext | null;
  attributes?: Record<string, string>;
  candidates?: unknown;
  status?: ElementStatus;
}

export interface ElementHistoryEntry {
  id: string;
  elementId: string;
  change: Record<string, unknown>;
  at: string;
}

export interface ElementsRepository {
  create(input: CreateElementInput): ElementRecord;
  get(id: string): ElementRecord | undefined;
  getByLogicalId(projectId: string, logicalId: string): ElementRecord | undefined;
  listByProject(projectId: string, filter?: { status?: ElementStatus }): ElementRecord[];
  update(id: string, patch: UpdateElementInput): ElementRecord | undefined;
  setStatus(id: string, status: ElementStatus, note?: string): ElementRecord | undefined;
  validateCandidate(id: string, candidate: LocatorCandidate, at?: string): ElementRecord | undefined;
  remove(id: string): boolean;
  history(elementId: string): ElementHistoryEntry[];
}

interface ElementRow {
  id: string;
  project_id: string;
  logical_id: string;
  page_node_id: string | null;
  description: string | null;
  role: string | null;
  accessible_name: string | null;
  structural_context: string | null;
  attributes: string;
  candidates: string;
  status: string;
  created_at: string;
  updated_at: string;
}

const ELEMENT_STATUS_SET = new Set<string>(ELEMENT_STATUSES);

export function checkElementStatus(value: unknown): ElementStatus {
  if (typeof value !== "string" || !ELEMENT_STATUS_SET.has(value)) {
    throw new ValidationError(`Invalid element status: ${String(value)}`);
  }
  return value as ElementStatus;
}

function parseCandidates(raw: string): LocatedCandidate[] {
  const parsed = JSON.parse(raw) as unknown;
  if (!Array.isArray(parsed)) {
    throw new Error("Stored element candidates are not an array");
  }
  return parsed as LocatedCandidate[];
}

function toRecord(row: ElementRow): ElementRecord {
  return {
    id: row.id,
    projectId: row.project_id,
    logicalId: row.logical_id,
    pageNodeId: row.page_node_id,
    description: row.description,
    role: row.role,
    accessibleName: row.accessible_name,
    structuralContext:
      row.structural_context === null
        ? null
        : (structuralContextSchema.parse(JSON.parse(row.structural_context)) as StructuralContext),
    attributes: JSON.parse(row.attributes) as Record<string, string>,
    candidates: parseCandidates(row.candidates),
    status: row.status as ElementStatus,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createElementsRepository(db: DatabaseSync, policy: LocatorPolicy): ElementsRepository {
  function validateCandidates(raw: unknown): LocatedCandidate[] {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw)) {
      throw new ValidationError("Element candidates must be an array");
    }
    const located: LocatedCandidate[] = [];
    raw.forEach((entry, index) => {
      const parsed = locatedCandidateSchema.safeParse(entry);
      if (!parsed.success) {
        const issues = parsed.error.issues
          .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
          .join("; ");
        throw new ValidationError(`Invalid locator candidate at index ${index}: ${issues}`);
      }
      const candidate = parsed.data.candidate;
      if (policy.forbidFragile) {
        if (candidate.strategy === "css") {
          const findings = detectFragile(candidate.value);
          if (findings.length > 0) {
            throw new ValidationError(
              `Fragile CSS candidate at index ${index} ("${candidate.value}"): ${findings
                .map((finding) => finding.detail)
                .join("; ")}`,
            );
          }
        }
        if (candidate.strategy === "attribute" && candidate.value.attribute === "class") {
          throw new ValidationError(`Class attribute candidate at index ${index} is fragile`);
        }
      }
      located.push(parsed.data);
    });
    return located;
  }

  function getRow(id: string): ElementRow | undefined {
    return db.prepare("SELECT * FROM elements WHERE id = ?").get(id) as ElementRow | undefined;
  }

  function get(id: string): ElementRecord | undefined {
    const row = getRow(id);
    return row === undefined ? undefined : toRecord(row);
  }

  function appendHistory(elementId: string, change: Record<string, unknown>): void {
    db.prepare("INSERT INTO element_history (id, element_id, change, at) VALUES (?, ?, ?, ?)").run(
      newId("evt"),
      elementId,
      JSON.stringify(change),
      nowIso(),
    );
  }

  function candidateKeyOf(candidate: LocatorCandidate): string {
    return JSON.stringify([candidate.strategy, candidate.value]);
  }

  return {
    get,
    create(input) {
      assertValidLogicalId(input.logicalId);
      const status = input.status === undefined ? "active" : checkElementStatus(input.status);
      const candidates = validateCandidates(input.candidates);
      const structural =
        input.structuralContext === undefined || input.structuralContext === null
          ? null
          : structuralContextSchema.parse(input.structuralContext);

      const id = newId("el");
      const timestamp = nowIso();
      try {
        db.prepare(
          `INSERT INTO elements
             (id, project_id, logical_id, page_node_id, description, role, accessible_name,
              structural_context, attributes, candidates, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          id,
          input.projectId,
          input.logicalId,
          input.pageNodeId ?? null,
          input.description ?? null,
          input.role ?? null,
          input.accessibleName ?? null,
          structural === null ? null : JSON.stringify(structural),
          JSON.stringify(input.attributes ?? {}),
          JSON.stringify(candidates),
          status,
          timestamp,
          timestamp,
        );
      } catch (error) {
        if (isUniqueConstraintError(error)) {
          throw new ConflictError(`Element "${input.logicalId}" already exists in project ${input.projectId}`, {
            cause: error,
          });
        }
        throw error;
      }
      appendHistory(id, { type: "create", logicalId: input.logicalId });
      return get(id)!;
    },
    getByLogicalId(projectId, logicalId) {
      const row = db
        .prepare("SELECT * FROM elements WHERE project_id = ? AND logical_id = ?")
        .get(projectId, logicalId) as ElementRow | undefined;
      return row === undefined ? undefined : toRecord(row);
    },
    listByProject(projectId, filter = {}) {
      const where = ["project_id = ?"];
      const values: SQLInputValue[] = [projectId];
      if (filter.status !== undefined) {
        where.push("status = ?");
        values.push(checkElementStatus(filter.status));
      }
      const rows = db
        .prepare(`SELECT * FROM elements WHERE ${where.join(" AND ")} ORDER BY logical_id`)
        .all(...values) as unknown as ElementRow[];
      return rows.map(toRecord);
    },
    update(id, patch) {
      const existing = getRow(id);
      if (existing === undefined) return undefined;

      const changes: Record<string, { before: unknown; after: unknown }> = {};
      const sets: string[] = [];
      const values: SQLInputValue[] = [];

      const trackField = (field: string, column: string, before: unknown, after: unknown, sqlValue: SQLInputValue): void => {
        if (JSON.stringify(before) === JSON.stringify(after)) return;
        sets.push(`${column} = ?`);
        values.push(sqlValue);
        changes[field] = { before, after };
      };

      if (patch.description !== undefined) {
        trackField("description", "description", existing.description, patch.description, patch.description);
      }
      if (patch.role !== undefined) {
        trackField("role", "role", existing.role, patch.role, patch.role);
      }
      if (patch.accessibleName !== undefined) {
        trackField("accessibleName", "accessible_name", existing.accessible_name, patch.accessibleName, patch.accessibleName);
      }
      if (patch.pageNodeId !== undefined) {
        trackField("pageNodeId", "page_node_id", existing.page_node_id, patch.pageNodeId, patch.pageNodeId);
      }
      if (patch.structuralContext !== undefined) {
        const before = existing.structural_context === null ? null : JSON.parse(existing.structural_context) as unknown;
        const after = patch.structuralContext === null ? null : structuralContextSchema.parse(patch.structuralContext);
        trackField("structuralContext", "structural_context", before, after, after === null ? null : JSON.stringify(after));
      }
      if (patch.attributes !== undefined) {
        const before = JSON.parse(existing.attributes) as unknown;
        const after = patch.attributes as unknown;
        if (JSON.stringify(before) !== JSON.stringify(after)) {
          sets.push("attributes = ?");
          values.push(JSON.stringify(patch.attributes));
          changes.attributes = { before, after };
        }
      }
      if (patch.candidates !== undefined) {
        const before = parseCandidates(existing.candidates) as unknown;
        const after = validateCandidates(patch.candidates) as unknown;
        if (JSON.stringify(before) !== JSON.stringify(after)) {
          sets.push("candidates = ?");
          values.push(JSON.stringify(validateCandidates(patch.candidates)));
          changes.candidates = { before, after };
        }
      }
      if (patch.status !== undefined) {
        const after = checkElementStatus(patch.status);
        if (existing.status !== after) {
          sets.push("status = ?");
          values.push(after);
          changes.status = { before: existing.status, after };
        }
      }

      if (sets.length === 0) return toRecord(existing);

      sets.push("updated_at = ?");
      values.push(nowIso());
      values.push(id);
      db.prepare(`UPDATE elements SET ${sets.join(", ")} WHERE id = ?`).run(...values);
      appendHistory(id, { type: "update", changes });
      return get(id);
    },
    setStatus(id, status, note) {
      const existing = getRow(id);
      if (existing === undefined) return undefined;
      const checked = checkElementStatus(status);
      if (existing.status === checked) return toRecord(existing);
      db.prepare("UPDATE elements SET status = ?, updated_at = ? WHERE id = ?").run(checked, nowIso(), id);
      appendHistory(id, {
        type: "status",
        before: existing.status,
        after: checked,
        ...(note !== undefined ? { note } : {}),
      });
      return get(id);
    },
    validateCandidate(id, candidate, at) {
      const existing = getRow(id);
      if (existing === undefined) return undefined;

      const candidates = parseCandidates(existing.candidates);
      const key = candidateKeyOf(candidate);
      let found = false;
      for (const located of candidates) {
        if (candidateKeyOf(located.candidate) === key) {
          located.meta.validatedAt = at ?? nowIso();
          found = true;
        }
      }
      if (!found) {
        throw new ValidationError(`Candidate ${key} is not registered on element ${id}`);
      }

      db.prepare("UPDATE elements SET candidates = ?, status = 'active', updated_at = ? WHERE id = ?").run(
        JSON.stringify(candidates),
        nowIso(),
        id,
      );
      appendHistory(id, { type: "validation", candidate });
      return get(id);
    },
    remove(id) {
      const result = db.prepare("DELETE FROM elements WHERE id = ?").run(id);
      return Number(result.changes) > 0;
    },
    history(elementId) {
      const rows = db
        .prepare("SELECT * FROM element_history WHERE element_id = ? ORDER BY rowid")
        .all(elementId) as unknown as { id: string; element_id: string; change: string; at: string }[];
      return rows.map((row) => ({
        id: row.id,
        elementId: row.element_id,
        change: JSON.parse(row.change) as Record<string, unknown>,
        at: row.at,
      }));
    },
  };
}