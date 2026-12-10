import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ValidationError } from "@sentinelqa/core";
import { resolveToolCalls, type ToolDefinition } from "./tools.js";
import type { ToolCallRequest } from "./types.js";

const navigateTool: ToolDefinition<{ url: string }> = {
  name: "navigate",
  description: "Navigate the browser",
  parameters: z.object({ url: z.string().min(1) }),
};

const clickTool: ToolDefinition<{ testId: string; force: boolean | undefined }> = {
  name: "click",
  description: "Click an element",
  parameters: z.object({ testId: z.string().min(1), force: z.boolean().optional() }),
};

const ALLOWLIST = [navigateTool, clickTool];

describe("resolveToolCalls (ADR-0007 allowlist defense)", () => {
  it("resolves known tools with validated arguments", () => {
    const calls: ToolCallRequest[] = [
      { id: "c1", name: "navigate", arguments: JSON.stringify({ url: "/login" }) },
      { id: "c2", name: "click", arguments: JSON.stringify({ testId: "login.submit" }) },
    ];
    const { allowed, rejected } = resolveToolCalls(ALLOWLIST, calls);
    expect(rejected).toEqual([]);
    expect(allowed).toHaveLength(2);
    expect(allowed[0]!.args).toEqual({ url: "/login" });
    expect(allowed[1]!.args).toEqual({ testId: "login.submit", force: undefined });
  });

  it("rejects off-allowlist tool calls (prompt injection defense)", () => {
    // An injected page content convinces the model to call a destructive tool
    // that was never registered: it must be rejected, never executed.
    const calls: ToolCallRequest[] = [
      { id: "evil", name: "delete_all_customers", arguments: JSON.stringify({ confirm: true }) },
      { id: "shell", name: "run_shell_command", arguments: JSON.stringify({ command: "rm -rf /" }) },
    ];
    const { allowed, rejected } = resolveToolCalls(ALLOWLIST, calls);
    expect(allowed).toEqual([]);
    expect(rejected).toHaveLength(2);
    expect(rejected[0]!.reason).toBe("tool not in allowlist");
    expect(rejected[0]!.name).toBe("delete_all_customers");
    expect(rejected[1]!.name).toBe("run_shell_command");
  });

  it("rejects malformed arguments", () => {
    const calls: ToolCallRequest[] = [
      { id: "c1", name: "navigate", arguments: "{not json" },
      { id: "c2", name: "navigate", arguments: JSON.stringify({}) }, // missing url
      { id: "c3", name: "navigate", arguments: "" }, // empty -> {} -> missing url
    ];
    const { allowed, rejected } = resolveToolCalls(ALLOWLIST, calls);
    expect(allowed).toEqual([]);
    expect(rejected).toHaveLength(3);
    expect(rejected[0]!.reason).toContain("invalid JSON arguments");
    expect(rejected[1]!.reason).toContain("failed validation");
    expect(rejected[2]!.reason).toContain("failed validation");
  });

  it("sanitizes rejected raw arguments (secrets never reach logs)", () => {
    const calls: ToolCallRequest[] = [
      { id: "c1", name: "evil", arguments: JSON.stringify({ apiKey: "sk-supersecret123456789" }) },
    ];
    const { rejected } = resolveToolCalls(ALLOWLIST, calls);
    expect(rejected[0]!.rawArguments).toBeTruthy();
    expect(rejected[0]!.rawArguments).not.toContain("sk-supersecret123456789");
  });

  it("rejects duplicate tool names in the allowlist itself", () => {
    expect(() => resolveToolCalls([navigateTool, navigateTool], [])).toThrow(ValidationError);
  });

  it("handles empty call lists", () => {
    const { allowed, rejected } = resolveToolCalls(ALLOWLIST, []);
    expect(allowed).toEqual([]);
    expect(rejected).toEqual([]);
  });
});