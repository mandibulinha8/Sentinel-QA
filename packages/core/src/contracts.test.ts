import { describe, expect, it } from "vitest";
import { newId } from "./ids.js";
import {
  approvalStatusSchema,
  entityMetaSchema,
  idSchema,
  paginationSchema,
  prioritySchema,
} from "./contracts/common.js";
import { provenanceSchema, requiresApproval } from "./contracts/provenance.js";
import { isTerminalJobStatus, jobKindSchema, jobStatusSchema } from "./contracts/jobs.js";

describe("idSchema", () => {
  it("accepts generated ids and rejects malformed ones", () => {
    expect(idSchema.safeParse(newId("prj")).success).toBe(true);
    expect(idSchema.safeParse(newId("checkout")).success).toBe(true);
    expect(idSchema.safeParse("not-an-id").success).toBe(false);
    expect(idSchema.safeParse("PRJ_abcdef").success).toBe(false);
    expect(idSchema.safeParse("prj_short").success).toBe(false);
  });
});

describe("common enums", () => {
  it("priority accepts known values only", () => {
    expect(prioritySchema.safeParse("high").success).toBe(true);
    expect(prioritySchema.safeParse("urgent").success).toBe(false);
  });

  it("approval status covers the test case lifecycle", () => {
    for (const status of ["draft", "pending-approval", "approved", "rejected", "deprecated"]) {
      expect(approvalStatusSchema.safeParse(status).success).toBe(true);
    }
    expect(approvalStatusSchema.safeParse("shipped").success).toBe(false);
  });

  it("entityMeta requires id and timestamps", () => {
    const valid = { id: newId("tc"), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    expect(entityMetaSchema.safeParse(valid).success).toBe(true);
    expect(entityMetaSchema.safeParse({ ...valid, id: "bad id" }).success).toBe(false);
    expect(entityMetaSchema.safeParse({ id: valid.id }).success).toBe(false);
  });

  it("pagination applies defaults", () => {
    const parsed = paginationSchema.parse({});
    expect(parsed).toEqual({ limit: 50, offset: 0 });
    expect(paginationSchema.safeParse({ limit: 0 }).success).toBe(false);
    expect(paginationSchema.safeParse({ offset: -1 }).success).toBe(false);
  });
});

describe("provenance", () => {
  it("parses complete provenance objects", () => {
    const parsed = provenanceSchema.parse({
      source: "documented",
      ref: "AUTH-REQ-001",
      note: "from spec",
    });
    expect(parsed.source).toBe("documented");
  });

  it("requires a known source", () => {
    expect(provenanceSchema.safeParse({ source: "guessed" }).success).toBe(false);
    expect(provenanceSchema.safeParse({}).success).toBe(false);
  });

  it("flags observed/inferred as pending approval", () => {
    expect(requiresApproval("observed")).toBe(true);
    expect(requiresApproval("inferred")).toBe(true);
    expect(requiresApproval("documented")).toBe(false);
    expect(requiresApproval("approved")).toBe(false);
  });
});

describe("job contracts", () => {
  it("kind enum covers all planned job types", () => {
    for (const kind of ["explore", "record", "design", "build", "compile", "run-suite", "quality", "maintenance"]) {
      expect(jobKindSchema.safeParse(kind).success).toBe(true);
    }
    expect(jobKindSchema.safeParse("deploy").success).toBe(false);
  });

  it("status enum and terminal detection", () => {
    expect(jobStatusSchema.safeParse("paused").success).toBe(true);
    expect(isTerminalJobStatus("finished")).toBe(true);
    expect(isTerminalJobStatus("failed")).toBe(true);
    expect(isTerminalJobStatus("cancelled")).toBe(true);
    expect(isTerminalJobStatus("running")).toBe(false);
    expect(isTerminalJobStatus("paused")).toBe(false);
  });
});