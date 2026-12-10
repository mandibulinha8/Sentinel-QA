import { describe, expect, it } from "vitest";
import { LocatorCodeError, locatorExpression } from "./locatorCode.js";

describe("locatorExpression", () => {
  it("compiles testid candidates", () => {
    expect(locatorExpression({ strategy: "testid", value: "login-submit" }, "data-testid")).toBe(
      'page.getByTestId("login-submit")',
    );
  });

  it("compiles testid with custom attribute", () => {
    expect(
      locatorExpression({ strategy: "testid", value: "x", idAttribute: "data-qa" }, "data-testid"),
    ).toBe(`page.locator(${JSON.stringify('[data-qa="x"]')})`);
  });

  it("compiles role candidates with name and pattern", () => {
    expect(locatorExpression({ strategy: "role", value: { role: "button", name: "Confirm order" } }, "data-testid")).toBe(
      'page.getByRole("button", { name: "Confirm order" })',
    );
    expect(locatorExpression({ strategy: "role", value: { role: "alert" } }, "data-testid")).toBe(
      'page.getByRole("alert")',
    );
    expect(
      locatorExpression({ strategy: "role", value: { role: "textbox", name: "Email", exact: true } }, "data-testid"),
    ).toBe('page.getByRole("textbox", { name: "Email", exact: true })');
    expect(
      locatorExpression({ strategy: "role", value: { role: "textbox", namePattern: "^Email" } }, "data-testid"),
    ).toBe('page.getByRole("textbox", { name: new RegExp("^Email") })');
  });

  it("compiles label, id and attribute candidates", () => {
    expect(locatorExpression({ strategy: "label", value: { text: "Email" } }, "data-testid")).toBe(
      'page.getByLabel("Email")',
    );
    expect(locatorExpression({ strategy: "label", value: { text: "Email", exact: true } }, "data-testid")).toBe(
      'page.getByLabel("Email", { exact: true })',
    );
    expect(locatorExpression({ strategy: "id", value: "submit-button" }, "data-testid")).toBe(
      'page.locator("#submit-button")',
    );
    expect(locatorExpression({ strategy: "attribute", value: { attribute: "name", value: "email" } }, "data-testid")).toBe(
      `page.locator(${JSON.stringify('[name="email"]')})`,
    );
  });

  it("compiles css candidates verbatim", () => {
    expect(locatorExpression({ strategy: "css", value: "form#checkout button[type=submit]" }, "data-testid")).toBe(
      'page.locator("form#checkout button[type=submit]")',
    );
  });

  it("escapes quotes in attribute values", () => {
    const selector = '[title="a\\"b"]';
    expect(locatorExpression({ strategy: "attribute", value: { attribute: "title", value: 'a"b' } }, "data-testid")).toBe(
      `page.locator(${JSON.stringify(selector)})`,
    );
  });

  it("refuses ai candidates and invalid ids/patterns", () => {
    expect(() => locatorExpression({ strategy: "ai", value: { description: "x" } }, "data-testid")).toThrow(
      LocatorCodeError,
    );
    expect(() => locatorExpression({ strategy: "id", value: "not a id" }, "data-testid")).toThrow(LocatorCodeError);
    expect(() =>
      locatorExpression({ strategy: "role", value: { role: "button", namePattern: "([" } }, "data-testid"),
    ).toThrow(LocatorCodeError);
  });
});