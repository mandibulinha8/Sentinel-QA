import { createServer, type AddressInfo, type Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { ProviderError, ValidationError } from "@sentinelqa/core";
import { AiCapabilityError, AiCancelledError, AiTimeoutError, StructuredOutputError } from "./errors.js";
import { HttpError, OpenAiCompatibleProvider, type OpenAiModelSettings, type OpenAiProviderOptions } from "./openai.js";
import type { AiCallMetrics } from "./types.js";

/**
 * Contract tests for the OpenAI-compatible client against a LOCAL simulated
 * HTTP server (instructions §21: CI never depends on a real LLM or network).
 * The server speaks the OpenAI chat-completions shape and can be scripted to
 * fail, delay, return invalid JSON or echo request details.
 */

interface ServerOutcome {
  status?: number;
  body?: unknown;
  delayMs?: number;
}

type ServerHandler = (body: Record<string, unknown>, requestIndex: number) => ServerOutcome | Promise<ServerOutcome>;

interface TestServer {
  baseUrl: string;
  requests: Array<{ body: Record<string, unknown>; headers: Record<string, unknown> }>;
  close(): Promise<void>;
}

async function startServer(handler: ServerHandler): Promise<TestServer> {
  const requests: TestServer["requests"] = [];
  const server: Server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      void (async () => {
        const body = raw === "" ? {} : (JSON.parse(raw) as Record<string, unknown>);
        requests.push({ body, headers: req.headers as Record<string, unknown> });
        const outcome = await handler(body, requests.length - 1);
        if (outcome.delayMs !== undefined && outcome.delayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, outcome.delayMs));
        }
        const status = outcome.status ?? 200;
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(outcome.body ?? { error: { message: "server error" } }));
      })();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

function chatCompletion(
  content: string | null,
  options: {
    toolCalls?: Array<{ id: string; name: string; arguments: string }>;
    promptTokens?: number;
    completionTokens?: number;
    finishReason?: string;
  } = {},
): Record<string, unknown> {
  return {
    choices: [
      {
        message: {
          content,
          ...(options.toolCalls !== undefined
            ? {
                tool_calls: options.toolCalls.map((call) => ({
                  id: call.id,
                  type: "function",
                  function: { name: call.name, arguments: call.arguments },
                })),
              }
            : {}),
        },
        finish_reason: options.finishReason ?? (options.toolCalls !== undefined ? "tool_calls" : "stop"),
      },
    ],
    usage: {
      prompt_tokens: options.promptTokens ?? 12,
      completion_tokens: options.completionTokens ?? 7,
    },
  };
}

const DEFAULT_MODEL: OpenAiModelSettings = {
  id: "m1",
  modelId: "test-model",
  roles: ["reasoning", "light"],
  capabilities: { structuredOutput: "none", vision: false, toolCalling: false },
};

function makeProvider(
  baseUrl: string,
  options: Partial<OpenAiProviderOptions> = {},
  models: OpenAiModelSettings[] = [DEFAULT_MODEL],
): OpenAiCompatibleProvider {
  return new OpenAiCompatibleProvider({
    provider: {
      id: "test-provider",
      name: "Test",
      kind: "openai-compatible",
      baseUrl,
      timeoutMs: 5000,
      maxRetries: 2,
      concurrency: 4,
    },
    models,
    sleep: async () => {}, // no real waiting in tests
    ...options,
  });
}

const servers: TestServer[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
});

async function trackedServer(handler: ServerHandler): Promise<TestServer> {
  const server = await startServer(handler);
  servers.push(server);
  return server;
}

describe("OpenAiCompatibleProvider — basic chat", () => {
  it("sends the chat completion request and parses the response", async () => {
    const server = await trackedServer(() => ({ body: chatCompletion("hola", { promptTokens: 20, completionTokens: 9 }) }));
    const provider = makeProvider(server.baseUrl, { apiKey: "sk-test-key-1234567890123456" });

    const result = await provider.chat({
      task: "t1",
      messages: [
        { role: "system", content: "sys" },
        { role: "user", content: "user" },
      ],
      temperature: 0.2,
      maxOutputTokens: 512,
    });

    expect(result.content).toBe("hola");
    expect(result.strategy).toBe("text");
    expect(result.attempts).toBe(1);
    expect(result.usage).toEqual({ promptTokens: 20, completionTokens: 9 });
    expect(result.finishReason).toBe("stop");

    const request = server.requests[0]!.body;
    expect(request["model"]).toBe("test-model");
    expect(request["temperature"]).toBe(0.2);
    expect(request["max_tokens"]).toBe(512);
    expect(request["response_format"]).toBeUndefined();
    expect(server.requests[0]!.headers["authorization"]).toBe("Bearer sk-test-key-1234567890123456");
  });

  it("omits the authorization header when no API key is configured", async () => {
    const server = await trackedServer(() => ({ body: chatCompletion("x") }));
    await makeProvider(server.baseUrl).chat({ task: "t", messages: [{ role: "user", content: "hi" }] });
    expect(server.requests[0]!.headers["authorization"]).toBeUndefined();
  });
});

describe("OpenAiCompatibleProvider — retries", () => {
  it("retries transient 503s and succeeds", async () => {
    let calls = 0;
    const server = await trackedServer(() => {
      calls += 1;
      return calls <= 2 ? { status: 503, body: { error: "unavailable" } } : { body: chatCompletion("recovered") };
    });
    const provider = makeProvider(server.baseUrl);

    const result = await provider.chat({ task: "t", messages: [{ role: "user", content: "hi" }] });
    expect(result.content).toBe("recovered");
    expect(result.attempts).toBe(3);
    expect(calls).toBe(3);
  });

  it("gives up after maxRetries with a ProviderError", async () => {
    const server = await trackedServer(() => ({ status: 500, body: { error: "always down" } }));
    const provider = makeProvider(server.baseUrl, {}, [
      { ...DEFAULT_MODEL },
    ]);
    // maxRetries comes from provider settings: rebuild with 1 retry.
    const limited = new OpenAiCompatibleProvider({
      provider: { id: "p", baseUrl: server.baseUrl, timeoutMs: 1000, maxRetries: 1, concurrency: 1 },
      models: [DEFAULT_MODEL],
      sleep: async () => {},
    });
    void provider;
    await expect(limited.chat({ task: "t", messages: [{ role: "user", content: "hi" }] })).rejects.toThrow(ProviderError);
    expect(server.requests.length).toBe(2); // initial + 1 retry
  });

  it("does not retry non-transient statuses", async () => {
    const server = await trackedServer(() => ({ status: 401, body: { error: "bad key" } }));
    const provider = makeProvider(server.baseUrl);
    await expect(provider.chat({ task: "t", messages: [{ role: "user", content: "hi" }] })).rejects.toThrow(HttpError);
    expect(server.requests.length).toBe(1);
  });
});

describe("OpenAiCompatibleProvider — timeout and cancellation", () => {
  it("throws AiTimeoutError when the server is too slow", async () => {
    const server = await trackedServer(() => ({ body: chatCompletion("late"), delayMs: 300 }));
    const provider = new OpenAiCompatibleProvider({
      provider: { id: "p", baseUrl: server.baseUrl, timeoutMs: 60, maxRetries: 0, concurrency: 1 },
      models: [DEFAULT_MODEL],
    });
    await expect(provider.chat({ task: "t", messages: [{ role: "user", content: "hi" }] })).rejects.toThrow(AiTimeoutError);
  });

  it("throws AiCancelledError when the caller aborts", async () => {
    const server = await trackedServer(() => ({ body: chatCompletion("x"), delayMs: 250 }));
    const provider = makeProvider(server.baseUrl);
    const controller = new AbortController();
    const promise = provider.chat({ task: "t", messages: [{ role: "user", content: "hi" }], signal: controller.signal });
    setTimeout(() => controller.abort(), 30);
    await expect(promise).rejects.toThrow(AiCancelledError);
  });

  it("fails fast when the signal is already aborted", async () => {
    const server = await trackedServer(() => ({ body: chatCompletion("x") }));
    const provider = makeProvider(server.baseUrl);
    const controller = new AbortController();
    controller.abort();
    await expect(provider.chat({ task: "t", messages: [{ role: "user", content: "hi" }], signal: controller.signal })).rejects.toThrow(
      AiCancelledError,
    );
    expect(server.requests.length).toBe(0);
  });
});

describe("OpenAiCompatibleProvider — structured output cascade", () => {
  const schema = z.object({ answer: z.string(), level: z.number() });
  const jsonSchema = {
    type: "object",
    properties: { answer: { type: "string" }, level: { type: "number" } },
    required: ["answer", "level"],
    additionalProperties: false,
  };

  it("uses native json_schema when the model supports it", async () => {
    const server = await trackedServer(() => ({ body: chatCompletion(JSON.stringify({ answer: "42", level: 1 })) }));
    const provider = makeProvider(server.baseUrl, {}, [
      { ...DEFAULT_MODEL, capabilities: { structuredOutput: "json_schema", vision: false, toolCalling: false } },
    ]);

    const result = await provider.chat({
      task: "t",
      messages: [{ role: "user", content: "hi" }],
      structured: { zod: schema, jsonSchema, name: "answer_schema" },
    });

    expect(result.data).toEqual({ answer: "42", level: 1 });
    expect(result.strategy).toBe("json_schema");
    const responseFormat = server.requests[0]!.body["response_format"] as Record<string, unknown>;
    expect(responseFormat["type"]).toBe("json_schema");
    const inner = responseFormat["json_schema"] as Record<string, unknown>;
    expect(inner["name"]).toBe("answer_schema");
    expect(inner["strict"]).toBe(true);
  });

  it("retries validation with a correction message when the first JSON is invalid", async () => {
    let calls = 0;
    const server = await trackedServer(() => {
      calls += 1;
      return { body: chatCompletion(calls === 1 ? JSON.stringify({ answer: 42, level: "x" }) : JSON.stringify({ answer: "ok", level: 2 })) };
    });
    const provider = makeProvider(server.baseUrl, {}, [
      { ...DEFAULT_MODEL, capabilities: { structuredOutput: "json_object", vision: false, toolCalling: false } },
    ]);

    const result = await provider.chat({
      task: "t",
      messages: [{ role: "user", content: "hi" }],
      structured: { zod: schema },
    });

    expect(result.data).toEqual({ answer: "ok", level: 2 });
    expect(result.attempts).toBe(2);
    const secondRequest = server.requests[1]!.body["messages"] as Array<Record<string, string>>;
    // system note + original user + correction assistant + correction user
    expect(secondRequest.some((message) => message["role"] === "assistant")).toBe(true);
    expect(secondRequest.some((message) => message["content"].includes("not valid"))).toBe(true);
  });

  it("degrades to strict prompt extraction when capabilities are none", async () => {
    const server = await trackedServer(() => ({
      body: chatCompletion('Sure! Here you go:\n```json\n{"answer": "fenced", "level": 3}\n```\n'),
    }));
    const provider = makeProvider(server.baseUrl); // capabilities.structuredOutput = "none"

    const result = await provider.chat({
      task: "t",
      messages: [{ role: "user", content: "hi" }],
      structured: { zod: schema },
    });

    expect(result.data).toEqual({ answer: "fenced", level: 3 });
    expect(result.strategy).toBe("prompt_extraction");
    expect(server.requests[0]!.body["response_format"]).toBeUndefined();
  });

  it("exhausts the full cascade and reports StructuredOutputError", async () => {
    const server = await trackedServer(() => ({ body: chatCompletion("I cannot do that") }));
    const provider = makeProvider(server.baseUrl, {}, [
      { ...DEFAULT_MODEL, capabilities: { structuredOutput: "json_object", vision: false, toolCalling: false } },
    ]);

    await expect(
      provider.chat({ task: "t", messages: [{ role: "user", content: "hi" }], structured: { zod: schema } }),
    ).rejects.toThrow(StructuredOutputError);
    // json_object strategy: 2 validation attempts; prompt_extraction: 2 more.
    expect(server.requests.length).toBe(4);
  });
});

describe("OpenAiCompatibleProvider — tool calling", () => {
  const navigateTool = {
    name: "navigate",
    description: "Navigate the browser to a URL",
    parameters: z.object({ url: z.string().min(1) }),
  };

  it("sends allowlisted tools and parses tool calls", async () => {
    const server = await trackedServer(() => ({
      body: chatCompletion(null, {
        toolCalls: [{ id: "call_1", name: "navigate", arguments: JSON.stringify({ url: "/login" }) }],
      }),
    }));
    const provider = makeProvider(server.baseUrl, {}, [
      { ...DEFAULT_MODEL, capabilities: { structuredOutput: "none", vision: false, toolCalling: true } },
    ]);

    const result = await provider.chat({
      task: "t",
      messages: [{ role: "user", content: "go to login" }],
      tools: [navigateTool],
    });

    expect(result.toolCalls).toEqual([{ id: "call_1", name: "navigate", arguments: '{"url":"/login"}' }]);
    expect(result.finishReason).toBe("tool_calls");

    const sentTools = server.requests[0]!.body["tools"] as Array<Record<string, unknown>>;
    expect(sentTools).toHaveLength(1);
    const fn = sentTools[0]!["function"] as Record<string, unknown>;
    expect(fn["name"]).toBe("navigate");
    expect(fn["parameters"]).toMatchObject({ type: "object" });
    expect(server.requests[0]!.body["tool_choice"]).toBe("auto");
  });

  it("refuses tool requests when the model lacks the capability (no HTTP call)", async () => {
    const server = await trackedServer(() => ({ body: chatCompletion("x") }));
    const provider = makeProvider(server.baseUrl); // toolCalling: false
    await expect(
      provider.chat({ task: "t", messages: [{ role: "user", content: "hi" }], tools: [navigateTool] }),
    ).rejects.toThrow(AiCapabilityError);
    expect(server.requests.length).toBe(0);
  });
});

describe("OpenAiCompatibleProvider — concurrency and metrics", () => {
  it("enforces the configured concurrency limit", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const server = await trackedServer(async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 30));
      inFlight -= 1;
      return { body: chatCompletion("x") };
    });
    const provider = new OpenAiCompatibleProvider({
      provider: { id: "p", baseUrl: server.baseUrl, timeoutMs: 5000, maxRetries: 0, concurrency: 2 },
      models: [DEFAULT_MODEL],
    });

    await Promise.all(
      Array.from({ length: 5 }, (_, index) => provider.chat({ task: `t${index}`, messages: [{ role: "user", content: "hi" }] })),
    );
    expect(maxInFlight).toBeLessThanOrEqual(2);
    expect(server.requests.length).toBe(5);
  });

  it("emits per-call metrics with tokens, latency and status", async () => {
    const metrics: AiCallMetrics[] = [];
    const server = await trackedServer(() => ({ body: chatCompletion("ok", { promptTokens: 30, completionTokens: 11 }) }));
    const provider = makeProvider(server.baseUrl, { onCall: (record) => metrics.push(record) });

    await provider.chat({
      task: "design.test-cases",
      role: "reasoning",
      correlationId: "cor_x",
      jobId: "job_x",
      messages: [{ role: "user", content: "hi" }],
    });

    expect(metrics).toHaveLength(1);
    const record = metrics[0]!;
    expect(record.task).toBe("design.test-cases");
    expect(record.role).toBe("reasoning");
    expect(record.providerId).toBe("test-provider");
    expect(record.modelId).toBe("m1");
    expect(record.mode).toBe("text");
    expect(record.status).toBe("ok");
    expect(record.promptTokens).toBe(30);
    expect(record.completionTokens).toBe(11);
    expect(record.attempts).toBe(1);
    expect(record.latencyMs).toBeGreaterThanOrEqual(0);
    expect(record.correlationId).toBe("cor_x");
    expect(record.jobId).toBe("job_x");
  });

  it("sanitizes secrets in error metrics", async () => {
    const metrics: AiCallMetrics[] = [];
    const server = await trackedServer(() => ({
      status: 400,
      body: { error: { message: "invalid key sk-aaaaaaaaaaaaaaaaaaaaaaaa provided" } },
    }));
    const provider = makeProvider(server.baseUrl, { onCall: (record) => metrics.push(record) });

    await expect(provider.chat({ task: "t", messages: [{ role: "user", content: "hi" }] })).rejects.toThrow();
    expect(metrics).toHaveLength(1);
    expect(metrics[0]!.status).toBe("error");
    expect(metrics[0]!.error).toBeTruthy();
    expect(metrics[0]!.error).not.toContain("sk-aaaaaaaaaaaaaaaaaaaaaaaa");
  });
});

describe("OpenAiCompatibleProvider — model resolution", () => {
  it("resolves models by logical id and by role", async () => {
    const server = await trackedServer(() => ({ body: chatCompletion("x") }));
    const models: OpenAiModelSettings[] = [
      { id: "reasoner", modelId: "big-model", roles: ["reasoning"], capabilities: { structuredOutput: "none", vision: false, toolCalling: false } },
      { id: "cheap", modelId: "small-model", roles: ["light"], capabilities: { structuredOutput: "none", vision: false, toolCalling: false } },
    ];
    const provider = makeProvider(server.baseUrl, { defaultRoles: { light: "cheap" } }, models);

    await provider.chat({ task: "t", model: "reasoner", messages: [{ role: "user", content: "hi" }] });
    expect(server.requests[0]!.body["model"]).toBe("big-model");

    await provider.chat({ task: "t", role: "light", messages: [{ role: "user", content: "hi" }] });
    expect(server.requests[1]!.body["model"]).toBe("small-model");
  });

  it("rejects unknown models and missing resolution", async () => {
    const server = await trackedServer(() => ({ body: chatCompletion("x") }));
    const provider = makeProvider(server.baseUrl, {}, [
      { ...DEFAULT_MODEL, id: "m1" },
      { ...DEFAULT_MODEL, id: "m2", modelId: "test-model-2" },
    ]);
    await expect(provider.chat({ task: "t", model: "ghost", messages: [] })).rejects.toThrow(ValidationError);
    // With several models, model/role must be explicit.
    await expect(provider.chat({ task: "t", messages: [] })).rejects.toThrow(ValidationError);
  });

  it("defaults to the only model of a single-model provider", async () => {
    const server = await trackedServer(() => ({ body: chatCompletion("x") }));
    const provider = makeProvider(server.baseUrl);
    const result = await provider.chat({ task: "t", messages: [{ role: "user", content: "hi" }] });
    expect(result.content).toBe("x");
    expect(server.requests[0]!.body["model"]).toBe("test-model");
  });

  it("rejects providers without models", () => {
    expect(
      () =>
        new OpenAiCompatibleProvider({
          provider: { id: "p", baseUrl: "http://localhost:1/v1" },
          models: [],
        }),
    ).toThrow(ValidationError);
  });
});