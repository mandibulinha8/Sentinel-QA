import { describe, expect, it } from "vitest";
import type { RecordedElement } from "@sentinelqa/browser";
import { buildCandidates, deriveLogicalId, identifyElement, sanitizeLogicalId, slugify, stableKey } from "./identify.js";

/**
 * Unit tests for the recorder's semantic identification (instructions §12,
 * ADR-0006): stable keys, logical-id derivation and strict locator ordering.
 */

function element(partial: Partial<RecordedElement> & { tag: string }): RecordedElement {
  return {
    role: null,
    accessibleName: null,
    testId: null,
    id: null,
    name: null,
    type: null,
    placeholder: null,
    text: null,
    value: null,
    checked: null,
    disabled: false,
    href: null,
    formAction: null,
    attributes: {},
    ...partial,
  };
}

describe("stableKey", () => {
  it("prefers testid, then id, then name, then role, then a structural fallback", () => {
    expect(stableKey(element({ tag: "input", testId: "a", id: "b", name: "c" }))).toBe("testid:a");
    expect(stableKey(element({ tag: "input", id: "b", name: "c" }))).toBe("id:b");
    expect(stableKey(element({ tag: "input", name: "c", type: "text" }))).toBe("name:c:text");
    expect(stableKey(element({ tag: "button", role: "button", accessibleName: "Save" }))).toBe("role:button:Save");
    expect(stableKey(element({ tag: "div", accessibleName: null }))).toBe("elem:div::");
  });

  it("keys differ for different elements (no collision between same-name fields of different types)", () => {
    const a = stableKey(element({ tag: "input", name: "q", type: "text" }));
    const b = stableKey(element({ tag: "input", name: "q", type: "checkbox" }));
    expect(a).not.toBe(b);
  });
});

describe("slugify", () => {
  it("lowercases, replaces separators and avoids leading digits", () => {
    expect(slugify("Save Changes")).toBe("save_changes");
    expect(slugify("  Hello, World!  ")).toBe("hello_world");
    expect(slugify("2fa code")).toBe("el_2fa_code");
    expect(slugify("!!!")).toBe("element");
  });
});

describe("sanitizeLogicalId", () => {
  it("preserves valid ids untouched", () => {
    expect(sanitizeLogicalId("login.email")).toBe("login.email");
    expect(sanitizeLogicalId("checkout.confirmButton")).toBe("checkout.confirmButton");
  });

  it("replaces illegal characters per segment, preserving case", () => {
    expect(sanitizeLogicalId("customer-form.name")).toBe("customer_form.name");
    expect(sanitizeLogicalId("my button!")).toBe("my_button_");
    expect(sanitizeLogicalId("a.b-c")).toBe("a.b_c");
  });

  it("handles empty segments and digit-leading segments", () => {
    expect(sanitizeLogicalId("a..b")).toBe("a.element.b");
    expect(sanitizeLogicalId("2fa.code")).toBe("el_2fa.code");
    expect(sanitizeLogicalId("")).toBeNull();
  });
});

describe("deriveLogicalId", () => {
  it("passes a well-formed data-testid through as the logical id", () => {
    expect(deriveLogicalId(element({ tag: "button", testId: "checkout.confirm" }))).toBe("checkout.confirm");
  });

  it("sanitizes hyphenated testids instead of falling back to the accessible name", () => {
    expect(deriveLogicalId(element({ tag: "input", testId: "customer-form.name", accessibleName: "Name" }))).toBe(
      "customer_form.name",
    );
    expect(deriveLogicalId(element({ tag: "button", testId: "customer-form.submit", accessibleName: "Create" }))).toBe(
      "customer_form.submit",
    );
  });

  it("falls back to name, accessible name, placeholder, then role", () => {
    expect(deriveLogicalId(element({ tag: "input", name: "email" }))).toBe("email");
    expect(deriveLogicalId(element({ tag: "button", accessibleName: "Add Item" }))).toBe("add_item");
    expect(deriveLogicalId(element({ tag: "input", placeholder: "Search here" }))).toBe("search_here");
    expect(deriveLogicalId(element({ tag: "input", role: "textbox" }))).toBe("textbox");
  });

  it("prefixes a namespace when provided", () => {
    expect(deriveLogicalId(element({ tag: "input", name: "email" }), "login")).toBe("login.email");
  });

  it("ignores namespaces that are not valid logical-id segments", () => {
    expect(deriveLogicalId(element({ tag: "input", name: "email" }), "9lives")).toBe("email");
  });
});

describe("buildCandidates", () => {
  it("orders candidates by strict policy: testid > role > label > id > attribute", () => {
    const candidates = buildCandidates(
      element({
        tag: "input",
        role: "textbox",
        accessibleName: "Email",
        testId: "login.email",
        id: "email-field",
        name: "email",
        type: "email",
      }),
    );
    const strategies = candidates.map((located) => located.candidate.strategy);
    expect(strategies).toEqual(["testid", "role", "label", "id", "attribute"]);
    expect(candidates[0]!.candidate.value).toBe("login.email");
    expect(candidates[1]!.candidate.value).toEqual({ role: "textbox", name: "Email", exact: true });
  });

  it("skips ids that look generated (long digit/hex runs)", () => {
    const candidates = buildCandidates(element({ tag: "input", id: "input-4815162342", name: "q" }));
    const strategies = candidates.map((located) => located.candidate.strategy);
    expect(strategies).not.toContain("id");
    expect(strategies).toContain("attribute");
  });

  it("only proposes label candidates for form-field roles", () => {
    const candidates = buildCandidates(element({ tag: "button", role: "button", accessibleName: "Save" }));
    const strategies = candidates.map((located) => located.candidate.strategy);
    expect(strategies).toEqual(["role"]);
  });

  it("marks every candidate as recorder-sourced", () => {
    const candidates = buildCandidates(element({ tag: "button", role: "button", accessibleName: "Save", testId: "s" }));
    for (const located of candidates) expect(located.meta.source).toBe("recorder");
  });
});

describe("identifyElement", () => {
  it("produces a complete target: key, logical id and candidates", () => {
    const target = identifyElement(element({ tag: "button", role: "button", accessibleName: "Save", testId: "save" }), "profile");
    expect(target.key).toBe("testid:save");
    expect(target.logicalId).toBe("save"); // testid is already namespaced
    expect(target.candidates.length).toBeGreaterThan(0);
  });
});
