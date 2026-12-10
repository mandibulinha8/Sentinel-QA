import { describe, expect, it } from "vitest";
import type { SemanticElement } from "@sentinelqa/browser";
import { explorerSafetySchema } from "./types.js";
import { classifyAction, isAllowedUrl, isDestructive } from "./safety.js";

/** Safety policies (instructions §7/§19): deterministic action gating. */

const safety = explorerSafetySchema.parse({});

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

describe("isDestructive", () => {
  it("matches destructive patterns in names, test ids and text (case-insensitive, ES+EN)", () => {
    expect(isDestructive(element({ accessibleName: "Delete customer" }), safety.destructivePatterns)).toBe(true);
    expect(isDestructive(element({ accessibleName: "Eliminar registro" }), safety.destructivePatterns)).toBe(true);
    expect(isDestructive(element({ testId: "user.logout" }), safety.destructivePatterns)).toBe(true);
    expect(isDestructive(element({ accessibleName: "Log out" }), safety.destructivePatterns)).toBe(true);
    expect(isDestructive(element({ accessibleName: "Save" }), safety.destructivePatterns)).toBe(false);
    expect(isDestructive(element({ accessibleName: "Delete row selection" }), safety.destructivePatterns)).toBe(true);
  });
});

describe("isAllowedUrl", () => {
  it("accepts same-origin URLs only", () => {
    expect(isAllowedUrl("http://app.local/customers", ["http://app.local"])).toBe(true);
    expect(isAllowedUrl("http://evil.example/steal", ["http://app.local"])).toBe(false);
    expect(isAllowedUrl("http://app.local:81/other-port", ["http://app.local"])).toBe(false);
    expect(isAllowedUrl("not a url", ["http://app.local"])).toBe(false);
  });

  it("accepts any origin when the allowlist is empty", () => {
    expect(isAllowedUrl("http://anything.example/x", [])).toBe(true);
  });
});

describe("classifyAction", () => {
  const origin = "http://app.local";

  it("allows safe buttons and links", () => {
    expect(classifyAction(element(), safety, origin).allowed).toBe(true);
    expect(classifyAction(element({ tag: "a", role: "link", href: "/customers", accessibleName: "Customers" }), safety, origin).allowed).toBe(true);
  });

  it("blocks non-activatable roles", () => {
    const result = classifyAction(element({ role: "textbox", tag: "input" }), safety, origin);
    expect(result.allowed).toBe(false);
    expect(result.reason).toContain("not activatable");
  });

  it("blocks disabled and invisible elements", () => {
    expect(classifyAction(element({ disabled: true }), safety, origin).allowed).toBe(false);
    expect(classifyAction(element({ visible: false }), safety, origin).allowed).toBe(false);
  });

  it("blocks destructive actions unless explicitly authorized", () => {
    const destructive = element({ accessibleName: "Delete account", testId: "account.delete" });
    expect(classifyAction(destructive, safety, origin).allowed).toBe(false);
    const authorized = explorerSafetySchema.parse({ allowDestructive: true });
    expect(classifyAction(destructive, authorized, origin).allowed).toBe(true);
  });

  it("blocks links leaving the allowed origins", () => {
    const external = element({ tag: "a", role: "link", href: "http://evil.example/x", accessibleName: "Click here" });
    const result = classifyAction(external, safety, origin);
    expect(result.allowed).toBe(false);
    expect(result.reason).toContain("origins");
  });

  it("allows same-origin absolute and relative links", () => {
    expect(classifyAction(element({ role: "link", tag: "a", href: "/customers" }), safety, origin).allowed).toBe(true);
    expect(classifyAction(element({ role: "link", tag: "a", href: `${origin}/customers` }), safety, origin).allowed).toBe(true);
  });

  it("allows fragment links (same-origin by construction — SPA hash routing)", () => {
    // Phase 10.5: #/route links are legitimate exploration targets.
    expect(classifyAction(element({ role: "link", tag: "a", href: "#/profile", accessibleName: "Profile" }), safety, origin).allowed).toBe(true);
    expect(classifyAction(element({ role: "link", tag: "a", href: "#section" }), safety, origin).allowed).toBe(true);
    // …but a destructive name is still blocked through the fragment link.
    expect(classifyAction(element({ role: "link", tag: "a", href: "#/logout", accessibleName: "Sign out" }), safety, origin).allowed).toBe(false);
  });

  it("blocks links without a navigable href", () => {
    expect(classifyAction(element({ role: "link", tag: "a", href: null }), safety, origin).allowed).toBe(false);
    expect(classifyAction(element({ role: "link", tag: "a", href: "" }), safety, origin).allowed).toBe(false);
    expect(classifyAction(element({ role: "link", tag: "a", href: "javascript:void(0)" }), safety, origin).allowed).toBe(false);
  });

  it("honors a custom activatable role list", () => {
    const only = explorerSafetySchema.parse({ activatableRoles: ["link"] });
    expect(classifyAction(element(), only, origin).allowed).toBe(false);
    expect(classifyAction(element({ role: "link", tag: "a", href: "/x" }), only, origin).allowed).toBe(true);
  });
});
