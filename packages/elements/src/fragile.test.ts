import { describe, expect, it } from "vitest";
import { detectFragile, isFragile } from "./fragile.js";

describe("detectFragile (CSS)", () => {
  it("flags positional selectors", () => {
    expect(isFragile("ul > li:nth-child(3)")).toBe(true);
    expect(detectFragile("div:nth-of-type(2) span")[0]!.rule).toBe("nth-position");
  });

  it("flags class-based selectors", () => {
    expect(isFragile("[class*=button]")).toBe(true);
    expect(isFragile(".Button_button__x7f2a")).toBe(true);
    expect(isFragile("[class^=css-]")).toBe(true);
  });

  it("flags style attribute selectors", () => {
    expect(isFragile("div[style$='important']")).toBe(true);
  });

  it("accepts semantic selectors", () => {
    expect(isFragile("#checkout-total")).toBe(false);
    expect(isFragile("form#checkout button[type=submit]")).toBe(false);
    expect(isFragile("[data-testid=checkout-confirm]")).toBe(false);
    expect(isFragile("main section article h2")).toBe(false);
    expect(isFragile(".btn-primary")).toBe(false); // short, no hash-like suffix
  });
});

describe("detectFragile (XPath and chains)", () => {
  it("flags positional XPath", () => {
    expect(isFragile("//div[2]/button")).toBe(true);
    expect(isFragile("(//input)[1]")).toBe(true);
    expect(detectFragile("//div[last()]/span")[0]!.rule).toBe("xpath-position");
  });

  it("flags index chains", () => {
    expect(isFragile("form >> nth=1 >> input")).toBe(true);
  });

  it("accepts semantic XPath", () => {
    expect(isFragile("//button[@data-testid='submit']")).toBe(false);
  });
});