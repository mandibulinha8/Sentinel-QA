import { GenericVisualAdapter } from "./adapter.js";
import { liquidFusionConfigSchema, type GenericAdapterConfig, type LiquidFusionConfig, type VisualGroundingAdapter } from "./contracts.js";

/**
 * Liquid Fusion adapter (instructions §6): a CONFIGURABLE preset of the
 * generic normalizing adapter. No response format is hard-coded in stone —
 * every field path, coordinate space and encoding is configuration, so the
 * integration adapts when the model's output shape changes.
 *
 * Defaults follow Liquid Fusion's documented conventions (0–1000 normalized
 * boxes under `result.bbox`), but everything can be overridden.
 */

export function liquidFusionToGenericConfig(config: LiquidFusionConfig): GenericAdapterConfig {
  return {
    name: config.name,
    url: config.url,
    space: config.space,
    request: {
      imageField: config.imageField,
      descriptionField: config.descriptionField,
      imageEncoding: "base64",
    },
    response: {
      bbox: config.bboxPath,
      bboxLayout: config.bboxLayout,
      ...(config.confidencePath !== undefined ? { confidence: config.confidencePath } : {}),
    },
    ...(config.bearerTokenEnv !== undefined ? { bearerTokenEnv: config.bearerTokenEnv } : {}),
    timeoutMs: config.timeoutMs,
  };
}

export class LiquidFusionAdapter implements VisualGroundingAdapter {
  readonly #inner: GenericVisualAdapter;

  constructor(config: LiquidFusionConfig, options: { fetch?: typeof fetch; resolveApiKey?: (envName: string) => string | undefined } = {}) {
    const parsed = liquidFusionConfigSchema.parse(config);
    this.#inner = new GenericVisualAdapter({
      config: liquidFusionToGenericConfig(parsed),
      ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
      ...(options.resolveApiKey !== undefined ? { resolveApiKey: options.resolveApiKey } : {}),
    });
  }

  get name(): string {
    return this.#inner.name;
  }

  ground(request: Parameters<VisualGroundingAdapter["ground"]>[0]): ReturnType<VisualGroundingAdapter["ground"]> {
    return this.#inner.ground(request);
  }
}

export { liquidFusionConfigSchema };
