import { z } from "zod";
import type { AiService } from "@sentinelqa/ai";
import type { FrontierPrioritizer, StatePurposeInferrer, StatePurposeInput } from "./types.js";

/**
 * AI reasoning over the local subgraph (instructions §7, ADR-0004):
 * frontier prioritization and screen-purpose inference.
 *
 * Defense in depth (§19): the model only orders/labels candidates the
 * algorithm already observed and vetted; its output is Zod-validated and
 * filtered against the known key set before it can influence execution.
 * Every failure degrades gracefully — the deterministic core never depends
 * on the model being available.
 */

export interface ReasonerOptions {
  ai: AiService;
  correlationId?: string;
  jobId?: string;
  /** Role used for these tasks (default "light": cheap, fast calls). */
  role?: "light" | "reasoning";
  /** Abort signal forwarded to the provider (job cancellation). */
  signal?: AbortSignal;
}

const prioritySchema = z.object({ order: z.array(z.string()) });
const purposeSchema = z.object({
  purpose: z.string(),
  functionality: z.array(z.string()),
});

/** Orders exploration candidates by expected discovery value. */
export function createPrioritizer(options: ReasonerOptions): FrontierPrioritizer {
  return async (input) => {
    if (input.candidates.length === 0) return [];
    const result = await options.ai.chat({
      task: "explore.prioritize",
      role: options.role ?? "light",
      correlationId: options.correlationId,
      jobId: options.jobId,
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
      messages: [
        {
          role: "system",
          content:
            "You are a QA exploration assistant. Order the given candidate actions by exploration value: " +
            "prefer actions that likely reveal new screens, states or data; avoid actions that look destructive, " +
            "irreversible or that would log the user out. Return ONLY keys from the candidate list as " +
            "{\"order\": [\"key\", ...]}. Never invent keys.",
        },
        { role: "user", content: JSON.stringify({ url: input.url, title: input.title, candidates: input.candidates }) },
      ],
      structured: { zod: prioritySchema, name: "exploration_priority" },
    });
    const data = result.data as { order?: unknown } | null;
    if (data === null || !Array.isArray(data["order"])) return [];
    const known = new Set(input.candidates.map((candidate) => candidate.key));
    const order = data["order"].filter((key): key is string => typeof key === "string" && known.has(key));
    const mentioned = new Set(order);
    const rest = input.candidates.filter((candidate) => !mentioned.has(candidate.key)).map((candidate) => candidate.key);
    return [...order, ...rest].map((key) => ({ key }));
  };
}

/** Infers the probable purpose/functionality of a discovered screen. */
export function createPurposeInferrer(options: ReasonerOptions): StatePurposeInferrer {
  return async (input: StatePurposeInput) => {
    const result = await options.ai.chat({
      task: "explore.infer-purpose",
      role: options.role ?? "light",
      correlationId: options.correlationId,
      jobId: options.jobId,
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
      messages: [
        {
          role: "system",
          content:
            "You describe UI screens for a QA knowledge base. Given one observed screen (url, title, headings, " +
            "forms), return {\"purpose\": string, \"functionality\": string[]}: one short sentence about what the " +
            "screen is for, and a list of its main functionalities. Base everything only on the given data.",
        },
        { role: "user", content: JSON.stringify(input) },
      ],
      structured: { zod: purposeSchema, name: "state_purpose" },
    });
    const data = result.data as { purpose?: unknown; functionality?: unknown } | null;
    if (data === null || typeof data["purpose"] !== "string" || data["purpose"] === "") return null;
    const functionality = Array.isArray(data["functionality"])
      ? data["functionality"].filter((item): item is string => typeof item === "string")
      : [];
    return { purpose: data["purpose"], functionality };
  };
}
