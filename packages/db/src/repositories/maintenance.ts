import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { ValidationError, nowIso } from "@sentinelqa/core";
import { isUniqueConstraintError } from "./_util.js";

/**
 * Intelligent Maintenance persistence (instructions §15, Phase 9): repair
 * proposals with their review lifecycle. The proposal document (diagnosis
 * evidence, original vs candidate state, changes, validation) is stored
 * verbatim as JSON; key fields are indexed for listing/filtering.
 *
 * The lifecycle state machine (proposed → approved/rejected → applied →
 * reverted) lives in @sentinelqa/maintenance; this repository only validates
 * the target status is known and persists it. Callers enforce transitions.
 */

// Mirror of @sentinelqa/maintenance contracts (kept local to avoid a
// persistence → domain dependency; values must stay in sync).
export const PROPOSAL_STATUSES = ["proposed", "approved", "rejected", "applied", "reverted"] as const;
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];

export const REPAIR_KINDS = ["element_candidates", "test_timing"] as const;
export type RepairKind = (typeof REPAIR_KINDS)[number];

const STATUS_SET = new Set<string>(PROPOSAL_STATUSES);
const KIND_SET = new Set<string>(REPAIR_KINDS);

export function checkProposalStatus(value: unknown): ProposalStatus {
  if (typeof value !== "string" || !STATUS_SET.has(value)) {
    throw new ValidationError(`Invalid proposal status: ${String(value)}`);
  }
  return value as ProposalStatus;
}

export function checkRepairKind(value: unknown): RepairKind {
  if (typeof value !== "string" || !KIND_SET.has(value)) {
    throw new ValidationError(`Invalid repair kind: ${String(value)}`);
  }
  return value as RepairKind;
}

export interface RepairProposalRecord {
  id: string;
  projectId: string;
  /** Primary affected test (the failed test the proposal targets). */
  testId: string;
  category: string;
  kind: RepairKind;
  elementLogicalId: string | null;
  confidence: number;
  status: ProposalStatus;
  /** Full diagnosis (evidence + category + explanation) — opaque document. */
  diagnosis: unknown;
  /** Original state snapshot (for review + revert) — opaque document. */
  original: unknown;
  /** Candidate state — opaque document. */
  candidate: unknown;
  /** Field-level changes (original vs candidate). */
  changes: unknown;
  affectedTests: string[];
  /** Validation outcome (null until validated by execution). */
  validation: unknown;
  createdAt: string;
  updatedAt: string;
}

export interface CreateProposalInput {
  id: string;
  projectId: string;
  testId: string;
  category: string;
  kind: RepairKind;
  elementLogicalId?: string | null;
  confidence: number;
  diagnosis: unknown;
  original: unknown;
  candidate: unknown;
  changes: unknown;
  affectedTests: string[];
  validation?: unknown;
}

export interface MaintenanceRepository {
  createProposal(input: CreateProposalInput): RepairProposalRecord;
  getProposal(projectId: string, id: string): RepairProposalRecord | undefined;
  listProposals(projectId: string, filter?: { status?: ProposalStatus; testId?: string }): RepairProposalRecord[];
  setProposalStatus(projectId: string, id: string, status: ProposalStatus): RepairProposalRecord | undefined;
  setProposalValidation(projectId: string, id: string, validation: unknown): RepairProposalRecord | undefined;
  removeProposal(projectId: string, id: string): boolean;
}

interface ProposalRow {
  id: string;
  project_id: string;
  test_id: string;
  category: string;
  kind: string;
  element_logical_id: string | null;
  confidence: number;
  status: string;
  diagnosis_json: string;
  original_json: string;
  candidate_json: string;
  changes_json: string;
  affected_tests_json: string;
  validation_json: string | null;
  created_at: string;
  updated_at: string;
}

function toRecord(row: ProposalRow): RepairProposalRecord {
  return {
    id: row.id,
    projectId: row.project_id,
    testId: row.test_id,
    category: row.category,
    kind: row.kind as RepairKind,
    elementLogicalId: row.element_logical_id,
    confidence: row.confidence,
    status: row.status as ProposalStatus,
    diagnosis: JSON.parse(row.diagnosis_json) as unknown,
    original: JSON.parse(row.original_json) as unknown,
    candidate: JSON.parse(row.candidate_json) as unknown,
    changes: JSON.parse(row.changes_json) as unknown,
    affectedTests: JSON.parse(row.affected_tests_json) as string[],
    validation: row.validation_json === null ? null : (JSON.parse(row.validation_json) as unknown),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createMaintenanceRepository(db: DatabaseSync): MaintenanceRepository {
  function getProposal(projectId: string, id: string): RepairProposalRecord | undefined {
    const row = db.prepare("SELECT * FROM repair_proposals WHERE project_id = ? AND id = ?").get(projectId, id) as
      | ProposalRow
      | undefined;
    return row === undefined ? undefined : toRecord(row);
  }

  return {
    getProposal,
    createProposal(input) {
      if (input.id.trim().length === 0) throw new ValidationError("Proposal id must not be empty");
      checkRepairKind(input.kind);
      const timestamp = nowIso();
      try {
        db.prepare(
          `INSERT INTO repair_proposals (
             id, project_id, test_id, category, kind, element_logical_id, confidence, status,
             diagnosis_json, original_json, candidate_json, changes_json, affected_tests_json,
             validation_json, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, 'proposed', ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          input.id,
          input.projectId,
          input.testId,
          input.category,
          input.kind,
          input.elementLogicalId ?? null,
          input.confidence,
          JSON.stringify(input.diagnosis),
          JSON.stringify(input.original),
          JSON.stringify(input.candidate),
          JSON.stringify(input.changes),
          JSON.stringify(input.affectedTests),
          input.validation === undefined ? null : JSON.stringify(input.validation),
          timestamp,
          timestamp,
        );
      } catch (error) {
        if (isUniqueConstraintError(error)) {
          throw new ValidationError(`Proposal "${input.id}" already exists`);
        }
        throw error;
      }
      return getProposal(input.projectId, input.id)!;
    },
    listProposals(projectId, filter) {
      const clauses = ["project_id = ?"];
      const values: SQLInputValue[] = [projectId];
      if (filter?.status !== undefined) {
        clauses.push("status = ?");
        values.push(checkProposalStatus(filter.status));
      }
      if (filter?.testId !== undefined) {
        clauses.push("test_id = ?");
        values.push(filter.testId);
      }
      const rows = db
        .prepare(`SELECT * FROM repair_proposals WHERE ${clauses.join(" AND ")} ORDER BY created_at, id`)
        .all(...values) as unknown as ProposalRow[];
      return rows.map(toRecord);
    },
    setProposalStatus(projectId, id, status) {
      checkProposalStatus(status);
      const existing = getProposal(projectId, id);
      if (existing === undefined) return undefined;
      db.prepare("UPDATE repair_proposals SET status = ?, updated_at = ? WHERE project_id = ? AND id = ?").run(
        status,
        nowIso(),
        projectId,
        id,
      );
      return getProposal(projectId, id);
    },
    setProposalValidation(projectId, id, validation) {
      const existing = getProposal(projectId, id);
      if (existing === undefined) return undefined;
      db.prepare("UPDATE repair_proposals SET validation_json = ?, updated_at = ? WHERE project_id = ? AND id = ?").run(
        validation === null ? null : JSON.stringify(validation),
        nowIso(),
        projectId,
        id,
      );
      return getProposal(projectId, id);
    },
    removeProposal(projectId, id) {
      const result = db.prepare("DELETE FROM repair_proposals WHERE project_id = ? AND id = ?").run(projectId, id);
      return Number(result.changes) > 0;
    },
  };
}
