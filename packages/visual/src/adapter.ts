import { ValidationError } from "@sentinelqa/core";
import {
  COORDINATE_SPACES,
  genericAdapterConfigSchema,
  type BoundingBox,
  type GenericAdapterConfig,
  type GroundingRequest,
  type GroundingResult,
  type VisualGroundingAdapter,
} from "./contracts.js";
import { centerOf, modelToClientBox, normalizeBoxLayout } from "./coordinate.js";

/**
 * Generic visual grounding adapter (instructions §6): a configurable HTTP
 * integration that NEVER assumes a concrete model response format. The
 * response shape is described by a field mapping (dot paths + bbox layout +
 * coordinate space) and normalized into the common {@link GroundingResult}.
 *
 * Liquid Fusion and other providers integrate through configuration (or the
 * preset in liquidfusion.ts), not through code changes.
 */

/** Resolves a dot path ("result.bbox_2d") inside a parsed JSON document. */
export function resolveDotPath(source: unknown, path: string): unknown {
  let current: unknown = source;
  for (const segment of path.split(".")) {
    if (current === null || current === undefined || typeof current !== "object") {
      throw new ValidationError(`Response field "${path}" not found (stopped at "${segment}")`);
    }
    current = (current as Record<string, unknown>)[segment];
  }
  if (current === undefined) throw new ValidationError(`Response field "${path}" is undefined`);
  return current;
}

function toNumberBox(value: unknown, path: string): BoundingBox | number[] {
  if (Array.isArray(value)) {
    if (value.length !== 4 || !value.every((entry) => typeof entry === "number")) {
      throw new ValidationError(`Response field "${path}" must be an array of 4 numbers`);
    }
    return value as [number, number, number, number];
  }
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    const numbers = ["x", "y", "width", "height"].map((key) => record[key]);
    if (numbers.every((entry) => typeof entry === "number")) {
      return { x: numbers[0] as number, y: numbers[1] as number, width: numbers[2] as number, height: numbers[3] as number };
    }
  }
  throw new ValidationError(`Response field "${path}" is not a numeric bbox`);
}

export interface GenericAdapterOptions {
  config: GenericAdapterConfig;
  /** Injectable fetch (defaults to globalThis.fetch). */
  fetch?: typeof fetch;
  /** Resolves the bearer token from an environment variable name. */
  resolveApiKey?: (envName: string) => string | undefined;
}

export class GenericVisualAdapter implements VisualGroundingAdapter {
  readonly name: string;
  readonly #config: GenericAdapterConfig;
  readonly #fetch: typeof fetch;
  readonly #resolveApiKey: (envName: string) => string | undefined;

  constructor(options: GenericAdapterOptions) {
    this.#config = genericAdapterConfigSchema.parse(options.config);
    this.name = this.#config.name;
    this.#fetch = options.fetch ?? globalThis.fetch;
    this.#resolveApiKey = options.resolveApiKey ?? ((envName: string) => process.env[envName]);
  }

  static parseConfig(raw: unknown): GenericAdapterConfig {
    return genericAdapterConfigSchema.parse(raw);
  }

  #buildBody(request: GroundingRequest): Record<string, unknown> {
    const reqConfig = this.#config.request;
    const imageField = reqConfig?.imageField ?? "image";
    const descriptionField = reqConfig?.descriptionField ?? "description";
    const imageEncoding = reqConfig?.imageEncoding ?? "base64";
    const bytes = request.screenshot;
    let image: unknown;
    if (imageEncoding === "base64") {
      image = Buffer.from(bytes).toString("base64");
    } else if (imageEncoding === "data-url") {
      image = `data:image/png;base64,${Buffer.from(bytes).toString("base64")}`;
    } else {
      image = Buffer.from(bytes);
    }
    return { [imageField]: image, [descriptionField]: request.description };
  }

  async ground(request: GroundingRequest): Promise<GroundingResult> {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (this.#config.bearerTokenEnv !== undefined) {
      const token = this.#resolveApiKey(this.#config.bearerTokenEnv);
      if (token !== undefined && token !== "") headers["authorization"] = `Bearer ${token}`;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.#config.timeoutMs);
    let response: Response;
    try {
      response = await this.#fetch(this.#config.url, {
        method: "POST",
        headers,
        body: JSON.stringify(this.#buildBody(request)),
        signal: controller.signal,
      });
    } catch (error) {
      throw new ValidationError(
        `Visual grounding request to ${this.#config.url} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      clearTimeout(timer);
    }
    if (!response.ok) {
      throw new ValidationError(`Visual grounding provider responded ${response.status}`);
    }

    let document: unknown;
    try {
      document = await response.json();
    } catch {
      throw new ValidationError("Visual grounding provider responded with non-JSON body");
    }

    const rawBox = resolveDotPath(document, this.#config.response.bbox);
    const box = toNumberBox(rawBox, this.#config.response.bbox);
    // Confidence is optional: a missing/unreadable path yields null (never an
    // invented value).
    let confidence: number | null = null;
    if (this.#config.response.confidence !== undefined) {
      try {
        const confidenceRaw = resolveDotPath(document, this.#config.response.confidence);
        if (typeof confidenceRaw === "number" && confidenceRaw >= 0 && confidenceRaw <= 1) confidence = confidenceRaw;
      } catch {
        confidence = null;
      }
    }

    const clientBox = modelToClientBox(box, this.#config.space, request.geometry, this.#config.response.bboxLayout);
    return {
      modelBox: normalizeBoxLayout(box, this.#config.response.bboxLayout),
      space: this.#config.space,
      clientBox,
      clientPoint: centerOf(clientBox),
      adapter: this.name,
      confidence,
      raw: document,
    };
  }
}

export { COORDINATE_SPACES };
