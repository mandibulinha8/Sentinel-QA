import type { LocatedCandidate } from "@sentinelqa/elements";
import type { RecordedElement, RecordedFormContext } from "@sentinelqa/browser";

/**
 * Recorder contracts (instructions §12, Phase 4).
 *
 * A recording is a sequence of high-level human actions. Each element-bearing
 * action carries an `IdentifiedTarget`: the raw semantic snapshot plus the
 * proposed logical id and strict locator candidates (testid > role > label >
 * id > attribute), ready for element-registry registration.
 */

/** An element action target with its semantic identity and locator proposal. */
export interface IdentifiedTarget {
  /** Raw semantic data captured in the page. */
  element: RecordedElement;
  /** Stable identity key used to coalesce repeated edits of the same field. */
  key: string;
  /** Proposed logical id for the element registry (dot-separated). */
  logicalId: string;
  /** Strict-priority locator candidates (evidence for registration). */
  candidates: LocatedCandidate[];
}

export type RecordedAction =
  | { kind: "navigate"; url: string; at: string }
  | { kind: "click"; target: IdentifiedTarget; at: string }
  | { kind: "fill"; target: IdentifiedTarget; value: string; at: string }
  | { kind: "select"; target: IdentifiedTarget; value: string; at: string }
  | { kind: "check"; target: IdentifiedTarget; checked: boolean; at: string }
  | { kind: "submit"; form: RecordedFormContext; at: string };

/** The outcome of a recording session. */
export interface Recording {
  recordingId: string;
  startUrl: string;
  actions: RecordedAction[];
  /** Distinct page URLs visited, in order. */
  pages: string[];
  startedAt: string;
  finishedAt: string;
}

/** Options for starting a recording session. */
export interface RecordingOptions {
  /** Logical project the recording belongs to (for element registration). */
  projectId: string;
  /** Starting URL the QA navigates to. */
  startUrl: string;
  /** Suggested namespace prefix for logical ids (e.g. the suite/page area). */
  namespace?: string;
  /** Called for every high-level action as it is recorded (live streaming). */
  onAction?: (action: RecordedAction) => void;
}
