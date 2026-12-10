import { collectElementReferences, hasPendingApproval, type TestIr } from "@sentinelqa/ir";
import type { QualityIssue, QualityReport } from "./contracts.js";

/**
 * Basic quality evaluation of built tests (instructions §13.11). This is the
 * phase-6 starter: static checks on the generated IR. The full Test Quality
 * Engine (type checking, flakiness, mutation testing, coverage metrics) is
 * phase 8 — nothing here invents metrics it cannot compute.
 */

const WEAK_CHECKS = new Set(["visible", "hidden", "enabled", "disabled"]);

export function evaluateTestQuality(
  ir: TestIr,
  options: { knownElements?: Iterable<string>; siblingStepSignatures?: Map<string, number> } = {},
): QualityReport {
  const issues: QualityIssue[] = [];
  const knownElements = options.knownElements !== undefined ? new Set(options.knownElements) : undefined;

  // 1. Every test must assert something (a test without assertions is a smoke
  //    of nothing — instructions §9: expectations are the core of a test).
  const asserts = ir.steps.filter((step) => step.kind === "assert");
  if (asserts.length === 0) {
    issues.push({ testId: ir.id, severity: "error", message: "Test contains no assertions" });
  }

  // 2. Element references must resolve against the known registry subset.
  const refs = collectElementReferences(ir.steps);
  if (knownElements !== undefined) {
    const unknown = [...new Set(refs.filter((ref) => !knownElements.has(ref)))];
    if (unknown.length > 0) {
      issues.push({ testId: ir.id, severity: "error", message: `Unresolved element references: ${unknown.join(", ")}` });
    }
  }

  // 3. Weak assertions: only stateless visibility checks (no content/value
  //    expectations) are flagged — they pass on almost any render.
  if (asserts.length > 0 && asserts.every((step) => step.kind === "assert" && WEAK_CHECKS.has(step.check))) {
    issues.push({
      testId: ir.id,
      severity: "warning",
      message: "Only weak (stateless) assertions: no content/value expectations verify the outcome",
    });
  }

  // 4. Hardcoded long waits: the IR has no sleep primitive, but very large
  //    explicit timeouts approximate hardcoded waiting.
  for (const [index, step] of ir.steps.entries()) {
    if ((step.kind === "waitFor" || step.kind === "assert") && step.timeoutMs !== undefined && step.timeoutMs > 20_000) {
      issues.push({
        testId: ir.id,
        severity: "warning",
        message: `Step ${index} (${step.kind}) has a very large timeoutMs (${step.timeoutMs}) — approximates hardcoded waiting`,
      });
    }
  }

  // 5. Duplicated tests: identical step sequences among siblings.
  const siblings = options.siblingStepSignatures;
  if (siblings !== undefined) {
    const signature = JSON.stringify(ir.steps.map((step) => ({ ...step, timeoutMs: undefined })));
    const count = siblings.get(signature) ?? 0;
    if (count > 1) {
      issues.push({ testId: ir.id, severity: "warning", message: "Duplicated step sequence shared with another built test" });
    }
  }

  // 6. Pending-approval provenance is expected from generated tests but must
  //    be visible (not an error — the review lifecycle handles it).
  if (hasPendingApproval(ir.steps)) {
    issues.push({
      testId: ir.id,
      severity: "warning",
      message: "Contains assertions pending QA approval (observed/inferred provenance)",
    });
  }

  // Score: errors dominate; warnings deduct lightly. Never negative, never
  // above 1. (Deterministic computation over real checks — no invented metric.)
  const errors = issues.filter((issue) => issue.severity === "error").length;
  const warnings = issues.filter((issue) => issue.severity === "warning").length;
  const score = Math.max(0, Math.min(1, 1 - errors * 0.34 - warnings * 0.1));

  return { testId: ir.id, score: Math.round(score * 100) / 100, issues };
}
