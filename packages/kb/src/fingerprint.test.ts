import { describe, expect, it } from "vitest";
import { computeStateFingerprint, type FingerprintInput } from "./fingerprint.js";

/** Layered state fingerprints (ADR-0005): semantic identity, noise-immune. */

const BASE_INPUT: FingerprintInput = {
  url: "http://app.local/customers?page=2&sort=name",
  title: "Customers",
  headings: ["Customer list"],
  rolesNames: [
    { role: "button", name: "New customer" },
    { role: "textbox", name: "Search" },
    { role: "link", name: "Profile" },
  ],
  forms: [
    {
      action: "/customers",
      method: "post",
      fields: [
        { tag: "input", type: "text", name: "name", label: "Name", required: true },
        { tag: "input", type: "email", name: "email", label: "Email", required: true },
      ],
    },
  ],
};

describe("computeStateFingerprint", () => {
  it("is stable for the same semantic state", () => {
    const a = computeStateFingerprint(BASE_INPUT);
    const b = computeStateFingerprint(BASE_INPUT);
    expect(a.hash).toBe(b.hash);
  });

  it("ignores configured noise patterns (timestamps, random ids)", () => {
    const noisy: FingerprintInput = {
      ...BASE_INPUT,
      title: "Customers 2026-12-10T14:03:22Z",
      rolesNames: [
        { role: "button", name: "New customer" },
        { role: "textbox", name: "Search" },
        { role: "link", name: "Profile sess_8f2a1c" },
      ],
    };
    const clean: FingerprintInput = {
      ...BASE_INPUT,
      title: "Customers",
      rolesNames: [
        { role: "button", name: "New customer" },
        { role: "textbox", name: "Search" },
        { role: "link", name: "Profile sess_9d4b7e" },
      ],
    };
    const options = { ignorePatterns: ["\\d{4}-\\d{2}-\\d{2}T[\\d:]+Z", "sess_[a-z0-9]+"] };
    expect(computeStateFingerprint(noisy, options).hash).toBe(computeStateFingerprint(clean, options).hash);
  });

  it("ignores configured query params and sorts the rest", () => {
    const options = { ignoreQueryParams: ["utm_source"] };
    const a = computeStateFingerprint(
      { ...BASE_INPUT, url: "http://app.local/customers?sort=name&page=2&utm_source=ads" },
      options,
    );
    const b = computeStateFingerprint({ ...BASE_INPUT, url: "http://app.local/customers?page=2&sort=name" });
    expect(a.hash).toBe(b.hash);
    expect(a.layers.url).toBe("/customers?page=2&sort=name");
  });

  it("ignores the origin (same app behind different hosts)", () => {
    const a = computeStateFingerprint({ ...BASE_INPUT, url: "http://localhost:5199/customers" });
    const b = computeStateFingerprint({ ...BASE_INPUT, url: "http://127.0.0.1:5199/customers" });
    expect(a.hash).toBe(b.hash);
  });

  it("normalizes trailing slashes", () => {
    const a = computeStateFingerprint({ ...BASE_INPUT, url: "http://app.local/customers/" });
    const b = computeStateFingerprint({ ...BASE_INPUT, url: "http://app.local/customers" });
    expect(a.hash).toBe(b.hash);
  });

  it("detects structural changes (new field, new button, different heading)", () => {
    const base = computeStateFingerprint(BASE_INPUT).hash;
    const extraField = computeStateFingerprint({
      ...BASE_INPUT,
      forms: [
        {
          action: "/customers",
          method: "post",
          fields: [
            ...BASE_INPUT.forms![0]!.fields,
            { tag: "input", type: "text", name: "phone", label: "Phone", required: false },
          ],
        },
      ],
    }).hash;
    const extraButton = computeStateFingerprint({
      ...BASE_INPUT,
      rolesNames: [...BASE_INPUT.rolesNames!, { role: "button", name: "Export" }],
    }).hash;
    const differentHeading = computeStateFingerprint({ ...BASE_INPUT, headings: ["All customers"] }).hash;
    expect(extraField).not.toBe(base);
    expect(extraButton).not.toBe(base);
    expect(differentHeading).not.toBe(base);
  });

  it("is order-independent for roles/names (DOM order is not semantics)", () => {
    const a = computeStateFingerprint(BASE_INPUT);
    const b = computeStateFingerprint({ ...BASE_INPUT, rolesNames: [...BASE_INPUT.rolesNames!].reverse() });
    expect(a.hash).toBe(b.hash);
  });

  it("exposes normalized layers for archiving", () => {
    const fp = computeStateFingerprint(BASE_INPUT);
    expect(fp.layers.url).toBe("/customers?page=2&sort=name");
    expect(fp.layers.title).toBe("Customers");
    expect(fp.layers.headings).toEqual(["Customer list"]);
    expect(fp.layers.rolesNames).toHaveLength(3);
    expect(fp.layers.forms[0]).toContain("POST");
  });

  it("ignores invalid regex patterns instead of crashing", () => {
    const fp = computeStateFingerprint(BASE_INPUT, { ignorePatterns: ["[invalid("] });
    expect(fp.hash).toMatch(/^[0-9a-f]{64}$/);
  });
});
