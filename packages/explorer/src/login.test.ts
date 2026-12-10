import { describe, expect, it } from "vitest";
import type { ObservedForm, ObservationSnapshot, SemanticElement } from "@sentinelqa/browser";
import {
  buildFieldLocator,
  findFormOf,
  findPasswordElement,
  findSubmitElement,
  findUsernameElement,
  hasLoginForm,
} from "./login.js";

/**
 * Deterministic login heuristics (phase 10 extension): pure functions over
 * observations — no browser, no AI, no credential values involved.
 */

function element(overrides: Partial<SemanticElement> = {}): SemanticElement {
  return {
    key: "el_0",
    tag: "button",
    role: "button",
    accessibleName: "Save",
    testId: null,
    id: null,
    name: null,
    type: null,
    placeholder: null,
    text: null,
    value: null,
    checked: null,
    disabled: false,
    visible: true,
    href: null,
    box: null,
    attributes: {},
    ...overrides,
  };
}

function observation(overrides: Partial<ObservationSnapshot> = {}): ObservationSnapshot {
  return {
    url: "http://app.local/login",
    title: "Login",
    capturedAt: "2026-01-01T00:00:00.000Z",
    headings: [],
    forms: [],
    elements: [],
    ...overrides,
  };
}

/** A classic login form fixture: email + password + "Sign in" button. */
function loginFixture(): ObservationSnapshot {
  const email = element({ key: "el_0", tag: "input", role: "textbox", accessibleName: "Email", testId: "login.email", type: "email", name: "email" });
  const password = element({ key: "el_1", tag: "input", role: "textbox", accessibleName: "Password", testId: "login.password", type: "password", name: "password" });
  const submit = element({ key: "el_2", tag: "button", role: "button", accessibleName: "Sign in", testId: "login.submit" });
  const form: ObservedForm = {
    key: "form_0",
    action: null,
    method: null,
    name: "login",
    fields: [
      { tag: "input", type: "email", name: "email", label: "Email", required: true },
      { tag: "input", type: "password", name: "password", label: "Password", required: true },
    ],
    elementKeys: ["el_0", "el_1", "el_2"],
  };
  return observation({ elements: [email, password, submit], forms: [form] });
}

describe("findPasswordElement / hasLoginForm", () => {
  it("detects the login form through the visible password field", () => {
    const obs = loginFixture();
    expect(hasLoginForm(obs)).toBe(true);
    expect(findPasswordElement(obs)?.key).toBe("el_1");
  });

  it("ignores hidden password fields and returns null without a login form", () => {
    const hidden = element({ key: "el_9", tag: "input", type: "password", visible: false });
    expect(hasLoginForm(observation({ elements: [hidden] }))).toBe(false);
    expect(findPasswordElement(observation({ elements: [] }))).toBeNull();
  });

  it("picks the first visible password field", () => {
    const first = element({ key: "el_a", tag: "input", type: "password" });
    const second = element({ key: "el_b", tag: "input", type: "password" });
    expect(findPasswordElement(observation({ elements: [first, second] }))?.key).toBe("el_a");
  });
});

describe("findUsernameElement", () => {
  it("prefers the type=email field of the login form", () => {
    const obs = loginFixture();
    const password = findPasswordElement(obs)!;
    expect(findUsernameElement(obs, password)?.key).toBe("el_0");
  });

  it("matches text fields by username pattern (name, label, placeholder)", () => {
    const byName = element({ key: "el_0", tag: "input", role: "textbox", type: "text", name: "usuario", accessibleName: null });
    const password = element({ key: "el_1", tag: "input", type: "password", name: "password" });
    const form: ObservedForm = {
      key: "form_0",
      action: null,
      method: null,
      name: null,
      fields: [{ tag: "input", type: "text", name: "usuario", label: null, required: false }],
      elementKeys: ["el_0", "el_1"],
    };
    const obs = observation({ elements: [byName, password], forms: [form] });
    expect(findUsernameElement(obs, password)?.key).toBe("el_0");
  });

  it("does not match fields outside the login form", () => {
    const outside = element({ key: "el_5", tag: "input", type: "text", name: "email", accessibleName: "Your email" });
    const password = element({ key: "el_1", tag: "input", type: "password" });
    const form: ObservedForm = { key: "form_0", action: null, method: null, name: null, fields: [], elementKeys: ["el_1"] };
    const obs = observation({ elements: [outside, password], forms: [form] });
    expect(findUsernameElement(obs, password)).toBeNull();
  });
});

describe("findSubmitElement", () => {
  it("prefers input[type=submit]", () => {
    const password = element({ key: "el_1", tag: "input", type: "password" });
    const submitInput = element({ key: "el_2", tag: "input", type: "submit" });
    const other = element({ key: "el_3", tag: "button", role: "button", accessibleName: "Sign in" });
    const form: ObservedForm = { key: "form_0", action: null, method: null, name: null, fields: [], elementKeys: ["el_1", "el_2", "el_3"] };
    const obs = observation({ elements: [password, submitInput, other], forms: [form] });
    expect(findSubmitElement(obs, password)?.key).toBe("el_2");
  });

  it("matches buttons by login-pattern accessible names (ES+EN)", () => {
    for (const name of ["Sign in", "Iniciar sesión", "Entrar", "Acceder", "Log in"]) {
      const password = element({ key: "el_1", tag: "input", type: "password" });
      const submit = element({ key: "el_2", tag: "button", role: "button", accessibleName: name });
      const form: ObservedForm = { key: "form_0", action: null, method: null, name: null, fields: [], elementKeys: ["el_1", "el_2"] };
      const obs = observation({ elements: [password, submit], forms: [form] });
      expect(findSubmitElement(obs, password)?.key).toBe("el_2");
    }
  });

  it("falls back to the form's first button, and to null without buttons", () => {
    const password = element({ key: "el_1", tag: "input", role: null, type: "password" });
    const plain = element({ key: "el_2", tag: "button", role: "button", accessibleName: "Continue" });
    const form: ObservedForm = { key: "form_0", action: null, method: null, name: null, fields: [], elementKeys: ["el_1", "el_2"] };
    expect(findSubmitElement(observation({ elements: [password, plain], forms: [form] }), password)?.key).toBe("el_2");
    expect(findSubmitElement(observation({ elements: [password], forms: [form] }), password)).toBeNull();
  });
});

describe("buildFieldLocator (strict order)", () => {
  it("prefers testid", () => {
    const obs = loginFixture();
    const candidate = buildFieldLocator(obs, obs.elements[0]!);
    expect(candidate).toEqual({ strategy: "testid", value: "login.email" });
  });

  it("falls back to role+accessible name when there is no testid", () => {
    const field = element({ key: "el_0", tag: "input", role: "textbox", accessibleName: "User name", testId: null, type: "text" });
    const candidate = buildFieldLocator(observation({ elements: [field] }), field);
    expect(candidate).toEqual({ strategy: "role", value: { role: "textbox", name: "User name", exact: true } });
  });

  it("falls back to the form label when role/testid are absent", () => {
    const field = element({ key: "el_0", tag: "input", role: null, accessibleName: "Email", testId: null, type: "text" });
    const form: ObservedForm = {
      key: "form_0",
      action: null,
      method: null,
      name: null,
      fields: [{ tag: "input", type: "text", name: null, label: "Email", required: true }],
      elementKeys: ["el_0"],
    };
    const obs = observation({ elements: [field], forms: [form] });
    expect(buildFieldLocator(obs, field)).toEqual({ strategy: "label", value: { text: "Email" } });
  });

  it("falls back to id, then to the name attribute", () => {
    const byId = element({ key: "el_0", tag: "input", role: null, accessibleName: null, testId: null, id: "user-field", type: "text" });
    expect(buildFieldLocator(observation({ elements: [byId] }), byId)).toEqual({ strategy: "id", value: "user-field" });
    const byName = element({ key: "el_1", tag: "input", role: null, accessibleName: null, testId: null, id: null, name: "usr", type: "text" });
    expect(buildFieldLocator(observation({ elements: [byName] }), byName)).toEqual({
      strategy: "attribute",
      value: { attribute: "name", value: "usr" },
    });
  });

  it("returns null when nothing strict is available (never guesses CSS)", () => {
    const bare = element({ key: "el_0", tag: "input", role: null, accessibleName: null, testId: null, id: null, name: null, type: "text" });
    expect(buildFieldLocator(observation({ elements: [bare] }), bare)).toBeNull();
  });
});

describe("findFormOf", () => {
  it("resolves the form containing an element key", () => {
    const obs = loginFixture();
    expect(findFormOf(obs, "el_1")?.name).toBe("login");
    expect(findFormOf(obs, "el_99")).toBeNull();
  });
});
