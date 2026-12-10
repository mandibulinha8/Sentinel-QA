/** Shared types for the browser engine. */

export type BrowserKind = "chromium" | "firefox" | "webkit";

export type WaitUntilState = "load" | "domcontentloaded" | "networkidle" | "commit";

export interface EngineConfig {
  browser?: BrowserKind;
  headless?: boolean;
  viewport?: { width: number; height: number };
  /** Default test id attribute for "testid" candidates without explicit idAttribute. */
  testIdAttribute?: string;
  /** Record Playwright traces into artifactsDir (per session). */
  traces?: boolean;
  artifactsDir?: string;
}

export interface SessionOptions {
  /** Path to a Playwright storage state JSON (authenticated sessions). */
  storageStatePath?: string;
}

export interface ElementBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** One interactive/semantic element captured from the page. */
export interface SemanticElement {
  /** Index-based key within the snapshot ("el_0", ...). */
  key: string;
  tag: string;
  role: string | null;
  accessibleName: string | null;
  testId: string | null;
  id: string | null;
  name: string | null;
  type: string | null;
  placeholder: string | null;
  text: string | null;
  value: string | null;
  checked: boolean | null;
  disabled: boolean;
  visible: boolean;
  href: string | null;
  box: ElementBox | null;
  attributes: Record<string, string>;
}

export interface SemanticSnapshot {
  url: string;
  title: string;
  capturedAt: string;
  elements: SemanticElement[];
}

export interface ElementIdentity {
  role: string | null;
  accessibleName: string | null;
}

export interface ConsoleLogEntry {
  type: string;
  text: string;
  at: string;
}

export interface NetworkEntry {
  method: string;
  url: string;
  resourceType: string;
  status: number | null;
  ok: boolean | null;
  at: string;
}

export interface ExpectedIdentity {
  role?: string;
  accessibleName?: string;
}

export interface CandidateValidation {
  unique: boolean;
  count: number;
  /** null when no expected identity was provided. */
  identityMatch: boolean | null;
  expected: ExpectedIdentity | null;
  actual: ElementIdentity | null;
}