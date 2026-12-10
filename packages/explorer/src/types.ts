import { z } from "zod";

/** Explorer contracts (instructions §7, ADR-0005/0007). */

export const explorerBudgetSchema = z.object({
  /** Maximum number of actions (clicks/form submissions) executed. */
  maxActions: z.number().int().positive().default(60),
  /** Maximum wall-clock duration in milliseconds. */
  maxDurationMs: z.number().int().positive().default(120_000),
  /** Maximum number of distinct states to visit. */
  maxStates: z.number().int().positive().default(25),
  /** Maximum depth of the DFS frontier from the start state. */
  maxDepth: z.number().int().positive().default(6),
});
export type ExplorerBudget = z.infer<typeof explorerBudgetSchema>;

export const explorerSafetySchema = z.object({
  /** Only navigate within these origins (default: the start URL origin). */
  allowedOrigins: z.array(z.string().min(1)).optional(),
  /** Action name/id substrings that mark an element destructive (case-insensitive). */
  destructivePatterns: z.array(z.string().min(1)).default([
    "delete",
    "remove",
    "erase",
    "drop",
    "logout",
    "log out",
    "sign out",
    "destroy",
    "purge",
    "reset password",
    "eliminar",
    "borrar",
    "cerrar sesión",
  ]),
  /** When true, destructive actions are allowed (default false — authorization gate). */
  allowDestructive: z.boolean().default(false),
  /** Roles considered safe to activate during exploration. */
  activatableRoles: z
    .array(z.string().min(1))
    .default(["button", "link", "checkbox", "switch", "tab", "menuitem", "option", "summary"]),
});
export type ExplorerSafety = z.infer<typeof explorerSafetySchema>;

export interface ExplorerResult {
  statesVisited: number;
  actionsExecuted: number;
  actionsSkipped: number;
  endpointsObserved: number;
  /** States marked stale because the same URL now yields a different fingerprint. */
  staleDetected: number;
  durationMs: number;
  stoppedReason: "completed" | "budget" | "stopped" | "error";
  reason?: string;
  error?: string;
  /** Present only when credentials were provided for authenticated exploration. */
  login?: ExplorerLoginOutcome;
}

/** Result of the (optional) deterministic login attempt on the initial state. */
export interface ExplorerLoginOutcome {
  attempted: boolean;
  succeeded: boolean;
  /** Why the login did not run / did not change the state (never contains secret values). */
  reason?: string;
}

/**
 * Project testing credentials for authenticated exploration. Values are used
 * to fill login forms IN MEMORY ONLY: they must never be persisted in job
 * params, emitted in events/traces, written to logs or stored in KB nodes.
 */
export interface ExplorerCredentials {
  /** Value for username/email-like fields (optional; some logins are password-only). */
  username?: string;
  /** Value for the password field — required for a login attempt to happen. */
  password: string;
}

export interface ExplorerEvent {
  at: string;
  type:
    | "state"
    | "transition"
    | "action"
    | "skipped"
    | "endpoint"
    | "budget"
    | "error";
  message: string;
  /** State fingerprint when relevant. */
  fingerprint?: string;
  /** Action name when relevant. */
  action?: string;
}

export interface ExplorerOptions {
  projectId: string;
  startUrl: string;
  budget?: Partial<ExplorerBudget>;
  safety?: Partial<ExplorerSafety>;
  /** Fingerprint noise configuration forwarded to the KB fingerprinter. */
  fingerprint?: {
    ignoreQueryParams?: readonly string[];
    ignorePatterns?: readonly string[];
  };
  /** Optional semantic reasoner (AI) used to prioritize the frontier. */
  prioritize?: FrontierPrioritizer;
  /** Optional AI inference of each new state's purpose (stored as inferred metadata). */
  inferPurpose?: StatePurposeInferrer;
  /**
   * Optional project credentials: when the initial observation contains a login
   * form (a password field), the explorer performs one deterministic login on
   * the start state and continues exploring from the authenticated state.
   * Values stay in memory only (never persisted/emitted/logged).
   */
  credentials?: ExplorerCredentials;
  /** Cooperative cancellation/abort checked between actions. */
  shouldStop?: () => boolean;
  /** Job-manager control point (pause/resume/cancel) between actions. */
  control?: ExplorerControl;
  onEvent?: (event: ExplorerEvent) => void;
  /** Milliseconds to wait after an action for the UI to settle. */
  settleMs?: number;
}

/**
 * Semantic prioritizer hook: given the current observation and the candidate
 * actions, returns an ordering (or filtered subset). Pure function of the
 * observation — the explorer never executes actions the reasoner invents
 * (instructions §19: the model prioritizes, algorithms execute). May be async
 * (AI-backed); failures fall back to the deterministic default order.
 */
export type FrontierPrioritizer = (input: {
  url: string;
  title: string;
  candidates: Array<{ key: string; role: string | null; name: string | null; testId: string | null }>;
}) => Array<{ key: string }> | Promise<Array<{ key: string }>>;

/** Semantic inference about one discovered state (AI, provenance=inferred). */
export interface StatePurposeInput {
  url: string;
  title: string;
  headings: string[];
  forms: Array<{ name: string | null; fields: Array<{ tag: string; type: string | null; name: string | null; label: string | null; required: boolean }> }>;
}

export interface StatePurpose {
  purpose: string;
  functionality: string[];
}

export type StatePurposeInferrer = (input: StatePurposeInput) => Promise<StatePurpose | null>;

/**
 * Cooperative control point wired to the job manager: `checkpoint()` honors
 * pause/resume and throws to cancel (the explorer propagates that error so the
 * job lands in `cancelled`, not `finished`).
 */
export interface ExplorerControl {
  checkpoint(): Promise<void>;
}
