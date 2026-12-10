import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ProviderError } from "@sentinelqa/core";
import { AiCancelledError } from "./errors.js";
import { SimulatedProvider, type SimulatedScriptEntry } from "./simulated.js";
import type { AiCallMetrics, AiChatRequest } from "./types.js";

const BASE_REQUEST: AiChatRequest = {
  task: "test.task",
  messages: [{ role: "user", content: "hello" }],
};

describe("SimulatedProvider", () => {
  it("serves scripted responses in queue order", async () => {
    const provider = new SimulatedProvider([
      { response: { content: "first" } },
      { match: { task: "other" }, response: { content: "nope" } },
      { response: { content: "second" } },
    ]);

    const first = await provider.chat(BASE_REQUEST);
    expect(first.content).toBe("first");
    const second = await provider.chat({ ...BASE_REQUEST, task: "test.task" });
    expect(second.content).toBe("second");
    expect(provider.calls).toHaveLength(2);
  });

  it("matches by task, role and message content", async () => {
    const provider = new SimulatedProvider([
      { match: { task: "design" }, response: { content: "design-response" } },
      { match: { role: "light" }, response: { content: "light-response" } },
      { match: { contentIncludes: "special token" }, response: { content: "matched-content" } },
    ]);

    expect((await provider.chat({ ...BASE_REQUEST, task: "design" })).content).toBe("design-response");
    expect((await provider.chat({ ...BASE_REQUEST, task: "x", role: "light" })).content).toBe("light-response");
    expect(
      (
        await provider.chat({
          ...BASE_REQUEST,
          messages: [{ role: "user", content: "find the special token here" }],
        })
      ).content,
    ).toBe("matched-content");
  });

  it("throws when the script is exhausted", async () => {
    const provider = new SimulatedProvider([{ response: { content: "once" } }]);
    await provider.chat(BASE_REQUEST);
    await expect(provider.chat(BASE_REQUEST)).rejects.toThrow(ProviderError);
  });

  it("supports repeat entries and dynamic responses", async () => {
    const provider = new SimulatedProvider([
      { repeat: true, response: (_request, callIndex) => ({ content: `call-${callIndex}` }) },
    ]);
    expect((await provider.chat(BASE_REQUEST)).content).toBe("call-0");
    expect((await provider.chat(BASE_REQUEST)).content).toBe("call-1");
  });

  it("injects failures deterministically", async () => {
    const provider = new SimulatedProvider([
      { response: { failWith: { message: "transient outage" } } },
      { response: { content: "recovered" } },
    ]);
    await expect(provider.chat(BASE_REQUEST)).rejects.toThrow(/transient outage/);
    expect((await provider.chat(BASE_REQUEST)).content).toBe("recovered");
  });

  it("serializes tool calls and reports finishReason", async () => {
    const provider = new SimulatedProvider([
      {
        response: {
          content: null,
          toolCalls: [{ id: "tc_1", name: "navigate", arguments: { url: "/login" } }],
        },
      },
    ]);
    const result = await provider.chat({ ...BASE_REQUEST, task: "t" });
    expect(result.finishReason).toBe("tool_calls");
    expect(result.toolCalls).toEqual([{ id: "tc_1", name: "navigate", arguments: '{"url":"/login"}' }]);
  });

  it("validates structured responses against the requested schema", async () => {
    const schema = z.object({ answer: z.string() });
    const ok = new SimulatedProvider([{ response: { content: JSON.stringify({ answer: "42" }) } }]);
    const good = await ok.chat({ ...BASE_REQUEST, structured: { zod: schema } });
    expect(good.data).toEqual({ answer: "42" });
    expect(good.strategy).toBe("prompt_extraction");

    const invalid = new SimulatedProvider([{ response: { content: JSON.stringify({ wrong: true }) } }]);
    await expect(invalid.chat({ ...BASE_REQUEST, structured: { zod: schema } })).rejects.toThrow(/failed schema validation/);

    const notJson = new SimulatedProvider([{ response: { content: "I cannot comply" } }]);
    await expect(notJson.chat({ ...BASE_REQUEST, structured: { zod: schema } })).rejects.toThrow(/not valid JSON/);
  });

  it("emits metrics for ok and error calls", async () => {
    const metrics: AiCallMetrics[] = [];
    const provider = new SimulatedProvider(
      [
        { response: { content: "ok", usage: { promptTokens: 10, completionTokens: 5 } } },
        { response: { failWith: { message: "boom" } } },
      ],
      { onCall: (record) => metrics.push(record) },
    );
    await provider.chat({ ...BASE_REQUEST, correlationId: "cor_1", jobId: "job_1", role: "light" });
    await expect(provider.chat({ ...BASE_REQUEST })).rejects.toThrow();

    expect(metrics).toHaveLength(2);
    expect(metrics[0]!.status).toBe("ok");
    expect(metrics[0]!.task).toBe("test.task");
    expect(metrics[0]!.correlationId).toBe("cor_1");
    // Reported usage keeps AI Activity token accounting consistent in CI.
    expect(metrics[0]!.promptTokens).toBe(10);
    expect(metrics[0]!.completionTokens).toBe(5);
    expect(metrics[1]!.status).toBe("error");
    expect(metrics[1]!.error).toContain("boom");
  });

  it("honors cancellation signals", async () => {
    const controller = new AbortController();
    const provider = new SimulatedProvider([{ response: { content: "x" } }]);
    controller.abort();
    await expect(provider.chat({ ...BASE_REQUEST, signal: controller.signal })).rejects.toThrow(AiCancelledError);
  });

  it("records every received request for assertions", async () => {
    const provider = new SimulatedProvider([
      { repeat: true, response: { content: "x" } },
    ] satisfies SimulatedScriptEntry[]);
    await provider.chat({ ...BASE_REQUEST, temperature: 0.3 });
    expect(provider.calls[0]!.temperature).toBe(0.3);
    expect(provider.calls[0]!.messages).toHaveLength(1);
  });
});