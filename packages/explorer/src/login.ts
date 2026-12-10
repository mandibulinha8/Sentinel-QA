import type { BrowserSession, ObservationSnapshot, ObservedForm, SemanticElement } from "@sentinelqa/browser";
import type { LocatorCandidate } from "@sentinelqa/elements";
import type { ExplorerCredentials, ExplorerEvent, ExplorerLoginOutcome } from "./types.js";

/**
 * Deterministic login for authenticated exploration (phase 10 extension).
 *
 * Rules (all deterministic, no AI):
 * - A login attempt happens ONLY on the initial state and ONLY when the
 *   observation contains a visible `type=password` field.
 * - Fields are located with the strict locator order (testid > role+name >
 *   label > id > attribute name) and every interaction verifies uniqueness
 *   (`count === 1`) before acting — ambiguous candidates are never picked.
 *   No CSS guessing is ever performed for credential fields.
 * - Credential values are used IN MEMORY ONLY: they are never emitted in
 *   events, never logged, never stored in KB nodes (instructions §19/ADR-0007).
 */

const sleep = (ms: number): Promise<void> => new Promise((res) => setTimeout(res, ms));

/** Heuristic name/label/placeholder patterns for username-like fields. */
const USERNAME_PATTERN = /user|email|e-mail|usuario|correo|cuenta|account|login|identificador/i;
/** Heuristic accessible-name/text patterns for login submit buttons. */
const SUBMIT_PATTERN = /sign\s?in|log\s?in|iniciar|entrar|acceder|submit|enviar|continue|continuar/i;

/** The observed form containing the given element key (if any). */
export function findFormOf(observation: ObservationSnapshot, elementKey: string): ObservedForm | null {
  for (const form of observation.forms) {
    if (form.elementKeys.includes(elementKey)) return form;
  }
  return null;
}

/** First visible `type=password` input — the marker of a login form. */
export function findPasswordElement(observation: ObservationSnapshot): SemanticElement | null {
  for (const element of observation.elements) {
    if (element.tag === "input" && element.type === "password" && element.visible) return element;
  }
  return null;
}

/** Visible elements belonging to the same form as the given element. */
function formMembers(observation: ObservationSnapshot, elementKey: string): SemanticElement[] {
  const form = findFormOf(observation, elementKey);
  if (form === null) return observation.elements.filter((element) => element.visible);
  return observation.elements.filter((element) => form.elementKeys.includes(element.key) && element.visible);
}

/**
 * Username/email field of the login form: same form as the password field;
 * `type=email` wins, otherwise a text-like field whose name/label/placeholder
 * matches the username pattern.
 */
export function findUsernameElement(observation: ObservationSnapshot, passwordElement: SemanticElement): SemanticElement | null {
  const members = formMembers(observation, passwordElement.key);
  const email = members.find((element) => element.type === "email");
  if (email !== undefined) return email;
  return (
    members.find((element) => {
      if (element.type !== undefined && element.type !== "" && element.type !== "text") return false;
      const haystack = [element.name ?? "", element.accessibleName ?? "", element.placeholder ?? "", element.id ?? ""].join(" ");
      return USERNAME_PATTERN.test(haystack);
    }) ?? null
  );
}

/**
 * Submit control of the login form: `type=submit` wins; otherwise a button
 * whose accessible name/text matches the login pattern; otherwise the form's
 * first button. Null means "press Enter in the password field instead".
 */
export function findSubmitElement(observation: ObservationSnapshot, passwordElement: SemanticElement): SemanticElement | null {
  const members = formMembers(observation, passwordElement.key);
  const submitInput = members.find((element) => element.tag === "input" && element.type === "submit");
  if (submitInput !== undefined) return submitInput;
  const buttons = members.filter((element) => element.role === "button" || element.tag === "button");
  const named = buttons.find((element) => SUBMIT_PATTERN.test(`${element.accessibleName ?? ""} ${element.text ?? ""}`));
  return named ?? buttons[0] ?? null;
}

/** The label text of a form field matching an element by accessible name. */
function labelOf(observation: ObservationSnapshot, element: SemanticElement): string | null {
  const form = findFormOf(observation, element.key);
  if (form === null || element.accessibleName === null) return null;
  const field = form.fields.find(
    (candidate) => candidate.label !== null && candidate.label.toLowerCase() === element.accessibleName?.toLowerCase(),
  );
  return field?.label ?? null;
}

/**
 * Strict locator candidate for a form field: testid > role+accessible name >
 * label > id > attribute name. Null when nothing strict is available (the
 * caller must skip — ambiguous/CSS guessing is never allowed for credentials).
 */
export function buildFieldLocator(observation: ObservationSnapshot, element: SemanticElement): LocatorCandidate | null {
  if (element.testId !== null && element.testId !== "") {
    return { strategy: "testid", value: element.testId };
  }
  if (element.role !== null && element.accessibleName !== null && element.accessibleName !== "") {
    return { strategy: "role", value: { role: element.role, name: element.accessibleName, exact: true } };
  }
  const label = labelOf(observation, element);
  if (label !== null && label !== "") {
    return { strategy: "label", value: { text: label } };
  }
  if (element.id !== null && element.id !== "") {
    return { strategy: "id", value: element.id };
  }
  if (element.name !== null && element.name !== "" && ["input", "select", "textarea"].includes(element.tag)) {
    return { strategy: "attribute", value: { attribute: "name", value: element.name } };
  }
  return null;
}

/** True when the observation exposes a login form (visible password field). */
export function hasLoginForm(observation: ObservationSnapshot): boolean {
  return findPasswordElement(observation) !== null;
}

export interface LoginAttemptResult {
  outcome: ExplorerLoginOutcome;
  /** Post-submit observation; present only when the form was submitted. */
  observation?: ObservationSnapshot;
}

type Emit = (event: Omit<ExplorerEvent, "at">) => void;

interface FilledField {
  /** True when the value was typed into a uniquely-located field. */
  filled: boolean;
}

/** Types a value into one field through its strict locator (uniqueness checked). */
async function fillField(
  session: BrowserSession,
  candidate: LocatorCandidate,
  value: string,
  fieldLabel: string,
  emit: Emit,
): Promise<FilledField> {
  const locator = session.locator(candidate);
  let count = 0;
  try {
    count = await locator.count();
  } catch {
    count = 0;
  }
  if (count !== 1) {
    emit({ type: "skipped", message: `login field "${fieldLabel}" skipped: locator resolved to ${count} elements (strict policy)` });
    return { filled: false };
  }
  try {
    await locator.fill(value, { timeout: 5_000 });
    return { filled: true };
  } catch (error) {
    emit({ type: "skipped", message: `login field "${fieldLabel}" could not be filled: ${error instanceof Error ? error.message : String(error)}` });
    return { filled: false };
  }
}

/**
 * Performs the deterministic login attempt on the initial observation.
 * Returns the outcome plus the post-submit observation when the form was
 * submitted (the caller records it and decides whether exploration continues
 * from the authenticated state). Never emits credential values.
 */
export async function attemptLogin(
  session: BrowserSession,
  observation: ObservationSnapshot,
  credentials: ExplorerCredentials,
  settleMs: number,
  emit: Emit,
): Promise<LoginAttemptResult> {
  const passwordElement = findPasswordElement(observation);
  if (passwordElement === null) {
    emit({ type: "state", message: "authenticated exploration skipped: no login form on the initial state" });
    return { outcome: { attempted: false, succeeded: false, reason: "no login form on the initial state" } };
  }
  const passwordCandidate = buildFieldLocator(observation, passwordElement);
  if (passwordCandidate === null) {
    emit({ type: "skipped", message: "login skipped: password field has no strict locator candidate" });
    return { outcome: { attempted: true, succeeded: false, reason: "password field has no strict locator candidate" } };
  }

  emit({ type: "state", message: "login form detected — attempting login with project credentials" });

  const username = credentials.username;
  if (username !== undefined && username !== "") {
    const usernameElement = findUsernameElement(observation, passwordElement);
    if (usernameElement === null) {
      emit({ type: "skipped", message: "no username/email field found in the login form — filling password only" });
    } else {
      const usernameCandidate = buildFieldLocator(observation, usernameElement);
      if (usernameCandidate === null) {
        emit({ type: "skipped", message: "login field \"username/email\" skipped: no strict locator candidate" });
        return { outcome: { attempted: true, succeeded: false, reason: "username field has no strict locator candidate" } };
      }
      const filled = await fillField(session, usernameCandidate, username, "username/email", emit);
      if (!filled.filled) return { outcome: { attempted: true, succeeded: false, reason: "username field could not be filled" } };
    }
  }

  const password = await fillField(session, passwordCandidate, credentials.password, "password", emit);
  if (!password.filled) return { outcome: { attempted: true, succeeded: false, reason: "password field could not be filled" } };

  // Submit: explicit submit control when uniquely locatable, otherwise Enter in the password field.
  const submitElement = findSubmitElement(observation, passwordElement);
  let submitted = false;
  if (submitElement !== null) {
    const submitCandidate = buildFieldLocator(observation, submitElement);
    if (submitCandidate !== null) {
      const submitLocator = session.locator(submitCandidate);
      let count = 0;
      try {
        count = await submitLocator.count();
      } catch {
        count = 0;
      }
      if (count === 1) {
        try {
          await submitLocator.click({ timeout: 5_000 });
          submitted = true;
        } catch (error) {
          emit({ type: "skipped", message: `login submit failed: ${error instanceof Error ? error.message : String(error)}` });
        }
      } else {
        emit({ type: "skipped", message: `login submit "${submitElement.accessibleName ?? "?"}" skipped: locator resolved to ${count} elements — pressing Enter instead` });
      }
    }
  }
  if (!submitted) {
    try {
      await session.locator(passwordCandidate).press("Enter", { timeout: 5_000 });
    } catch (error) {
      emit({ type: "skipped", message: `login submit (Enter) failed: ${error instanceof Error ? error.message : String(error)}` });
      return { outcome: { attempted: true, succeeded: false, reason: "login submit failed" } };
    }
  }

  await session.page.waitForLoadState("domcontentloaded", { timeout: 5_000 }).catch(() => undefined);
  await sleep(settleMs);
  await session.waitForDomQuiescence();
  const after = await session.captureObservation();
  emit({ type: "state", message: `login submitted — captured post-login state at ${after.url}` });
  return { outcome: { attempted: true, succeeded: false }, observation: after };
}
