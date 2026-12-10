import { describe, expect, it } from "vitest";
import type { AiChatResult, AiService } from "@sentinelqa/ai";
import {
  interpretCase,
  interpretDeterministically,
  interpretWithAi,
  validateInterpretation,
  type CaseLike,
} from "./index.js";
import type { BuildContext } from "./contracts.js";

/**
 * Interpretation tests (instructions §13): AI interpretation with defensive
 * validation (stubbed chat surface — CI-reproducible) and the deterministic
 * template fallback.
 */

const CONTEXT: BuildContext = {
  baseUrl: "http://127.0.0.1:9999/",
  elements: [
    { logicalId: "login.email", role: "textbox", accessibleName: "Email", description: "Email field" },
    { logicalId: "login.password", role: "textbox", accessibleName: "Password", description: "Password field" },
    { logicalId: "login.submit", role: "button", accessibleName: "Sign in", description: "Sign in" },
    { logicalId: "login.errorMessage", role: "alert", accessibleName: null, description: "Login error" },
  ],
  pages: [{ urlPattern: "/#/login", name: "Login" }],
  requirements: [{ id: "REQ-LOGIN", title: "Login", description: "Users sign in with email and password." }],
};

function epCase(overrides: Partial<CaseLike> = {}): CaseLike {
  return {
    id: "TC-001",
    title: "Email: Not an email",
    description: "Verify the Email field with an invalid value.",
    objective: "Invalid emails are rejected.",
    requirementIds: ["REQ-LOGIN"],
    preconditions: [],
    testData: [{ "login.email": "banana" }],
    steps: [{ order: 1, action: 'Enter banana in "Email" and submit the form.' }],
    expectedResults: [
      {
        description: 'The value "banana" (Not an email) is rejected with a validation error.',
        provenance: { source: "documented", ref: "REQ-LOGIN" },
      },
    ],
    oracleMode: "requirement",
    priority: "high",
    risk: "high",
    confidence: 0.8,
    ...overrides,
  };
}

/** Stub chat surface returning a canned payload. */
function stubAi(payload: unknown): { chat: Pick<AiService, "chat"> } {
  return {
    chat: (async () => ({
      content: JSON.stringify(payload),
      data: payload,
      toolCalls: [],
      finishReason: "stop",
      usage: { promptTokens: 10, completionTokens: 20 },
      strategy: "prompt_extraction",
      attempts: 1,
    })) as Pick<AiService, "chat">["chat"],
  };
}

describe("deterministic interpretation", () => {
  it("interprets an EP case: fill + submit click + alert assertion", () => {
    const result = interpretDeterministically(epCase(), CONTEXT);
    expect(result).not.toBeNull();
    expect(result!.source).toBe("deterministic");
    expect(result!.steps).toEqual([
      { kind: "fill", element: "login.email", value: "banana" },
      { kind: "click", element: "login.submit" },
    ]);
    expect(result!.assertions).toEqual([
      { expectedIndex: 0, target: { element: "login.errorMessage" }, check: "visible" },
    ]);
  });

  it("rejects values that do not come from the case data", () => {
    const result = interpretDeterministically(
      epCase({ steps: [{ order: 1, action: 'Enter invented in "Email" and submit the form.' }] }),
      CONTEXT,
    );
    expect(result).toBeNull();
  });

  it("rejects ambiguous element names (never auto-picks)", () => {
    const ambiguous: BuildContext = {
      ...CONTEXT,
      elements: [
        ...CONTEXT.elements,
        { logicalId: "signup.email", role: "textbox", accessibleName: "Email", description: null },
      ],
    };
    const result = interpretDeterministically(epCase(), ambiguous);
    expect(result).toBeNull();
  });

  it("rejects unknown step templates", () => {
    const result = interpretDeterministically(
      epCase({ steps: [{ order: 1, action: "Do something magical with the form." }] }),
      CONTEXT,
    );
    expect(result).toBeNull();
  });

  it("rejects expected results without a deterministic mapping", () => {
    const result = interpretDeterministically(
      epCase({
        expectedResults: [
          { description: "The dashboard shows a welcome banner.", provenance: { source: "documented" } },
        ],
      }),
      CONTEXT,
    );
    expect(result).toBeNull();
  });
});

describe("AI interpretation (stubbed)", () => {
  const validPayload = {
    steps: [
      { kind: "navigate", target: "/#/login" },
      { kind: "fill", element: "login.email", value: "banana" },
      { kind: "fill", element: "login.password", value: "x" },
      { kind: "click", element: "login.submit" },
    ],
    assertions: [
      { expectedIndex: 0, target: { element: "login.errorMessage" }, check: "visible" },
    ],
    justification: "Login form under test; error element validates rejection.",
  };

  it("accepts a valid interpretation", async () => {
    const result = await interpretCase(
      epCase({ testData: [{ "login.email": "banana" }, { "login.password": "x" }] }),
      CONTEXT,
      { chat: stubAi(validPayload) },
    );
    expect(result).not.toBeNull();
    expect(result!.source).toBe("ai");
    expect(result!.steps).toHaveLength(4);
  });

  it("rejects interpretations referencing unknown elements", async () => {
    const payload = {
      ...validPayload,
      steps: [
        { kind: "navigate", target: "/#/login" },
        { kind: "fill", element: "login.mystery", value: "banana" },
      ],
    };
    const result = await interpretWithAi(epCase(), CONTEXT, { chat: stubAi(payload) });
    expect(result).toBeNull();
  });

  it("rejects invented fill values", async () => {
    const payload = {
      ...validPayload,
      steps: [
        { kind: "navigate", target: "/#/login" },
        { kind: "fill", element: "login.email", value: "not-in-test-data" },
      ],
    };
    const result = await interpretWithAi(epCase(), CONTEXT, { chat: stubAi(payload) });
    expect(result).toBeNull();
  });

  it("rejects when an expected result is not covered by any assertion", async () => {
    const payload = { ...validPayload, assertions: [] };
    const result = await interpretWithAi(epCase(), CONTEXT, { chat: stubAi(payload) });
    expect(result).toBeNull();
  });

  it("rejects assertions referencing out-of-range expected results", async () => {
    const payload = {
      ...validPayload,
      assertions: [{ expectedIndex: 5, target: { url: true }, check: "contains", expected: "/dashboard" }],
    };
    const result = await interpretWithAi(epCase(), CONTEXT, { chat: stubAi(payload) });
    expect(result).toBeNull();
  });

  it("falls back to deterministic interpretation when the AI fails", async () => {
    const failing = {
      chat: (async () => {
        throw new Error("provider down");
      }) as Pick<AiService, "chat">["chat"],
    };
    const result = await interpretCase(epCase(), CONTEXT, { chat: failing });
    expect(result).not.toBeNull();
    expect(result!.source).toBe("deterministic");
  });

  it("falls back when the AI answers schema-invalid garbage", async () => {
    const result = await interpretCase(epCase(), CONTEXT, { chat: stubAi({ nonsense: true }) });
    expect(result).not.toBeNull();
    expect(result!.source).toBe("deterministic");
  });
});

describe("validateInterpretation — matrix mode", () => {
  it("allows {{identifier}} templates derived from data keys", () => {
    const testCase = epCase({
      testData: [
        { "login.email": "a@x.com" },
        { "login.email": "b@x.com" },
      ],
    });
    const payload = {
      steps: [{ kind: "fill", element: "login.email", value: "{{login_email}}" }],
      assertions: [{ expectedIndex: 0, target: { element: "login.errorMessage" }, check: "visible" }],
    };
    const validated = validateInterpretation(payload, testCase, CONTEXT);
    expect(validated).not.toBeNull();
  });

  it("rejects templates in literal (single-row) mode", () => {
    const payload = {
      steps: [{ kind: "fill", element: "login.email", value: "{{login_email}}" }],
      assertions: [{ expectedIndex: 0, target: { element: "login.errorMessage" }, check: "visible" }],
    };
    const validated = validateInterpretation(payload, epCase(), CONTEXT);
    expect(validated).toBeNull();
  });
});
