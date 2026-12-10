import { describe, expect, it } from "vitest";
import { ValidationError } from "@sentinelqa/core";
import { aiConfigSchema } from "@sentinelqa/config";
import { createAiService } from "./manager.js";
import type { AiCallMetrics } from "./types.js";

/**
 * Manager tests use an injected fetch stub (no network, no real provider):
 * they verify routing by role/model, API key resolution and metrics wiring.
 */

const CONFIG = aiConfigSchema.parse({
  providers: [
    {
      id: "local",
      name: "Local Ollama",
      kind: "openai-compatible",
      baseUrl: "http://localhost:11434/v1",
      apiKeyEnv: "SENTINELQA_TEST_KEY",
      timeoutMs: 1000,
      maxRetries: 0,
      concurrency: 1,
    },
    {
      id: "cloud",
      name: "Cloud Provider",
      kind: "openai-compatible",
      baseUrl: "https://api.example.test/v1",
    },
  ],
  models: [
    { id: "reasoner", modelId: "big-model", providerId: "local", roles: ["reasoning"] },
    { id: "cheap", modelId: "small-model", providerId: "cloud", roles: ["light"] },
  ],
  defaultRoles: { reasoning: "reasoner", light: "cheap" },
});

interface CapturedRequest {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

function fetchStub(captured: CapturedRequest[]): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const headers: Record<string, string> = {};
    const rawHeaders = init?.headers;
    if (rawHeaders !== undefined) {
      if (rawHeaders instanceof Headers) {
        for (const [key, value] of rawHeaders.entries()) headers[key.toLowerCase()] = value;
      } else if (Array.isArray(rawHeaders)) {
        for (const [key, value] of rawHeaders) headers[String(key).toLowerCase()] = String(value);
      } else {
        for (const [key, value] of Object.entries(rawHeaders as Record<string, string>)) {
          headers[key.toLowerCase()] = String(value);
        }
      }
    }
    captured.push({
      url,
      headers,
      body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
    });
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: "stubbed" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 5, completion_tokens: 3 },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;
}

describe("createAiService", () => {
  it("resolves models by explicit id and by role", () => {
    const service = createAiService({ config: CONFIG, resolveApiKey: () => undefined });

    const byId = service.resolveModel({ model: "reasoner" });
    expect(byId.providerId).toBe("local");
    expect(byId.model.modelId).toBe("big-model");

    const byRole = service.resolveModel({ role: "light" });
    expect(byRole.providerId).toBe("cloud");
    expect(byRole.model.id).toBe("cheap");

    expect(() => service.resolveModel({ model: "ghost" })).toThrow(ValidationError);
    expect(() => service.resolveModel({ role: "vision" })).toThrow(ValidationError);
    expect(() => service.resolveModel({})).toThrow(ValidationError);
  });

  it("routes chat calls to the provider that serves the resolved model", async () => {
    const captured: CapturedRequest[] = [];
    const service = createAiService({
      config: CONFIG,
      resolveApiKey: (envName) => (envName === "SENTINELQA_TEST_KEY" ? "sk-manager-test-key" : undefined),
      fetch: fetchStub(captured),
    });

    await service.chat({ task: "t1", role: "reasoning", messages: [{ role: "user", content: "hi" }] });
    await service.chat({ task: "t2", role: "light", messages: [{ role: "user", content: "hi" }] });
    await service.chat({ task: "t3", model: "reasoner", messages: [{ role: "user", content: "hi" }] });

    expect(captured).toHaveLength(3);
    expect(captured[0]!.url).toBe("http://localhost:11434/v1/chat/completions");
    expect(captured[0]!.body["model"]).toBe("big-model");
    expect(captured[0]!.headers["authorization"]).toBe("Bearer sk-manager-test-key");
    expect(captured[1]!.url).toBe("https://api.example.test/v1/chat/completions");
    expect(captured[1]!.body["model"]).toBe("small-model");
    expect(captured[1]!.headers["authorization"]).toBeUndefined(); // no apiKeyEnv on cloud provider
    expect(captured[2]!.body["model"]).toBe("big-model");
  });

  it("wires the metrics sink through routing", async () => {
    const metrics: AiCallMetrics[] = [];
    const service = createAiService({
      config: CONFIG,
      resolveApiKey: () => undefined,
      fetch: fetchStub([]),
      onCall: (record) => metrics.push(record),
    });

    await service.chat({ task: "design.cases", role: "light", correlationId: "cor_m", messages: [] });
    expect(metrics).toHaveLength(1);
    expect(metrics[0]!.providerId).toBe("cloud");
    expect(metrics[0]!.modelId).toBe("cheap");
    expect(metrics[0]!.role).toBe("light");
    expect(metrics[0]!.status).toBe("ok");
  });

  it("lists configured models", () => {
    const service = createAiService({ config: CONFIG, resolveApiKey: () => undefined });
    expect(service.listModels().map((model) => model.id).sort()).toEqual(["cheap", "reasoner"]);
    expect(service.providers.size).toBe(2);
  });
});