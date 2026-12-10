import { ValidationError, sanitizeString } from "@sentinelqa/core";
import type { ToolCallRequest, ToolDefinition } from "./types.js";

/**
 * Tool allowlist resolution (ADR-0007 #2, instructions §19).
 *
 * The model may only invoke tools registered by the orchestrator. Every call
 * is checked against the allowlist and its arguments validated with the
 * registered Zod schema BEFORE anything executes. Off-allowlist calls are
 * rejected (never silently dropped) so the orchestrator can log them.
 */

export interface ResolvedToolCall<T = unknown> {
  id: string;
  name: string;
  /** Zod-validated arguments. */
  args: T;
}

export interface RejectedToolCall {
  id: string | null;
  name: string | null;
  reason: string;
  /** Raw arguments (sanitized) for the audit trail. */
  rawArguments: string | null;
}

export interface ToolCallResolution {
  allowed: ResolvedToolCall[];
  rejected: RejectedToolCall[];
}

export function resolveToolCalls(
  allowlist: readonly ToolDefinition[],
  calls: readonly ToolCallRequest[],
): ToolCallResolution {
  const byName = new Map<string, ToolDefinition>();
  for (const tool of allowlist) {
    if (byName.has(tool.name)) {
      throw new ValidationError(`Duplicate tool name in allowlist: ${tool.name}`);
    }
    byName.set(tool.name, tool);
  }

  const allowed: ResolvedToolCall[] = [];
  const rejected: RejectedToolCall[] = [];

  for (const call of calls) {
    const name = typeof call.name === "string" ? call.name : "";
    const tool = name !== "" ? byName.get(name) : undefined;

    if (tool === undefined) {
      // Defense against prompt injection: never execute unknown tools.
      rejected.push({
        id: call.id ?? null,
        name: name === "" ? null : sanitizeString(name),
        reason: "tool not in allowlist",
        rawArguments: call.arguments === undefined ? null : sanitizeString(String(call.arguments)),
      });
      continue;
    }

    let parsedJson: unknown;
    try {
      const raw = call.arguments === undefined || call.arguments === "" ? "{}" : call.arguments;
      parsedJson = JSON.parse(raw);
    } catch (error) {
      rejected.push({
        id: call.id ?? null,
        name: tool.name,
        reason: `invalid JSON arguments: ${error instanceof Error ? error.message : String(error)}`,
        rawArguments: sanitizeString(String(call.arguments)),
      });
      continue;
    }

    const result = tool.parameters.safeParse(parsedJson);
    if (!result.success) {
      rejected.push({
        id: call.id ?? null,
        name: tool.name,
        reason: `arguments failed validation: ${result.error.issues
          .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
          .join("; ")}`,
        rawArguments: sanitizeString(String(call.arguments)),
      });
      continue;
    }

    allowed.push({ id: call.id ?? "", name: tool.name, args: result.data });
  }

  return { allowed, rejected };
}