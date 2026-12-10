import { describe, expect, it } from "vitest";
import { GenericVisualAdapter, resolveDotPath } from "./adapter.js";
import { LiquidFusionAdapter, liquidFusionToGenericConfig } from "./liquidfusion.js";
import type { GenericAdapterConfig, GroundingRequest, LiquidFusionConfig, ScreenshotGeometry } from "./contracts.js";

/**
 * Adapter tests (instructions §6): the configurable normalizing adapter must
 * accept arbitrary response shapes (no concrete format assumed) and convert
 * coordinates correctly. Uses an injected fetch — no real network.
 */

const GEOMETRY: ScreenshotGeometry = {
  imageWidth: 1440,
  imageHeight: 900,
  viewportWidth: 1440,
  viewportHeight: 900,
  devicePixelRatio: 1,
  fullPage: false,
};

function request(description = "the signature canvas"): GroundingRequest {
  return { description, screenshot: new Uint8Array([1, 2, 3]), geometry: GEOMETRY };
}

/** Builds a fetch stub returning a canned JSON body. */
function stubFetch(body: unknown, init: { status?: number } = {}): typeof fetch {
  return (async () =>
    ({
      ok: (init.status ?? 200) < 400,
      status: init.status ?? 200,
      json: async () => body,
    }) as Response) as typeof fetch;
}

describe("resolveDotPath", () => {
  it("resolves nested paths", () => {
    expect(resolveDotPath({ result: { bbox: [1, 2, 3, 4] } }, "result.bbox")).toEqual([1, 2, 3, 4]);
  });

  it("throws on missing paths", () => {
    expect(() => resolveDotPath({ a: 1 }, "b.c")).toThrow();
  });
});

describe("GenericVisualAdapter", () => {
  const baseConfig: GenericAdapterConfig = {
    name: "test-adapter",
    url: "http://localhost:9/v1/ground",
    space: "absolute-pixels",
    request: undefined,
    response: { bbox: "bbox", bboxLayout: "xywh", confidence: "confidence" },
    timeoutMs: 5000,
  };

  it("normalizes an absolute-pixels xywh response", async () => {
    const adapter = new GenericVisualAdapter({
      config: baseConfig,
      fetch: stubFetch({ bbox: [100, 200, 50, 60], confidence: 0.9 }),
    });
    const result = await adapter.ground(request());
    expect(result.modelBox).toEqual({ x: 100, y: 200, width: 50, height: 60 });
    expect(result.clientBox).toEqual({ x: 100, y: 200, width: 50, height: 60 });
    expect(result.clientPoint).toEqual({ x: 125, y: 230 });
    expect(result.confidence).toBe(0.9);
    expect(result.adapter).toBe("test-adapter");
  });

  it("normalizes a normalized-1000 response with x1y1x2y2 layout", async () => {
    const adapter = new GenericVisualAdapter({
      config: { ...baseConfig, space: "normalized-1000", response: { bbox: "result.bbox_2d", bboxLayout: "x1y1x2y2", confidence: "result.score" } },
      fetch: stubFetch({ result: { bbox_2d: [0, 0, 1000, 1000], score: 0.75 } }),
    });
    const result = await adapter.ground(request());
    expect(result.clientBox).toEqual({ x: 0, y: 0, width: 1440, height: 900 });
    expect(result.confidence).toBe(0.75);
  });

  it("normalizes a percent response with an object bbox", async () => {
    const adapter = new GenericVisualAdapter({
      config: { ...baseConfig, space: "percent", response: { bbox: "data.region", bboxLayout: "xywh" } },
      fetch: stubFetch({ data: { region: { x: 10, y: 10, width: 20, height: 20 } } }),
    });
    const result = await adapter.ground(request());
    // 10% of 1440x900 = 144x90 origin; 20% = 288x180 size.
    expect(result.clientBox).toEqual({ x: 144, y: 90, width: 288, height: 180 });
  });

  it("serializes the request image per configuration", async () => {
    let capturedBody: Record<string, unknown> = {};
    const fetchStub = (async (_url: string | URL | Request, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return { ok: true, status: 200, json: async () => ({ bbox: [0, 0, 10, 10] }) } as Response;
    }) as typeof fetch;
    const adapter = new GenericVisualAdapter({
      config: {
        ...baseConfig,
        request: { imageField: "screenshot_b64", descriptionField: "text", imageEncoding: "base64" },
      },
      fetch: fetchStub,
    });
    await adapter.ground(request("find me"));
    expect(capturedBody["screenshot_b64"]).toBe(Buffer.from(new Uint8Array([1, 2, 3])).toString("base64"));
    expect(capturedBody["text"]).toBe("find me");
  });

  it("sends a bearer token resolved from the environment", async () => {
    let capturedHeaders: Record<string, string> = {};
    const fetchStub = (async (_url: string | URL | Request, init?: RequestInit) => {
      capturedHeaders = init?.headers as Record<string, string>;
      return { ok: true, status: 200, json: async () => ({ bbox: [0, 0, 1, 1] }) } as Response;
    }) as typeof fetch;
    const adapter = new GenericVisualAdapter({
      config: { ...baseConfig, bearerTokenEnv: "TEST_VISION_TOKEN" },
      fetch: fetchStub,
      resolveApiKey: () => "secret-token",
    });
    await adapter.ground(request());
    expect(capturedHeaders["authorization"]).toBe("Bearer secret-token");
  });

  it("surfaces provider errors", async () => {
    const adapter = new GenericVisualAdapter({ config: baseConfig, fetch: stubFetch({}, { status: 503 }) });
    await expect(adapter.ground(request())).rejects.toThrow(/503/);
  });

  it("rejects malformed bbox responses", async () => {
    const adapter = new GenericVisualAdapter({ config: baseConfig, fetch: stubFetch({ bbox: [1, 2] }) });
    await expect(adapter.ground(request())).rejects.toThrow();
  });
});

describe("LiquidFusionAdapter", () => {
  const lfConfig: LiquidFusionConfig = {
    name: "liquid-fusion",
    url: "http://localhost:9/ground",
    space: "normalized-1000",
    imageField: "image",
    descriptionField: "prompt",
    bboxPath: "result.bbox",
    bboxLayout: "xywh",
    timeoutMs: 5000,
  };

  it("maps its config to the generic adapter", () => {
    const generic = liquidFusionToGenericConfig(lfConfig);
    expect(generic.url).toBe(lfConfig.url);
    expect(generic.space).toBe("normalized-1000");
    expect(generic.response?.bbox).toBe("result.bbox");
    expect(generic.request?.descriptionField).toBe("prompt");
  });

  it("grounds with the documented Liquid Fusion shape", async () => {
    const adapter = new LiquidFusionAdapter(lfConfig, {
      fetch: stubFetch({ result: { bbox: [250, 250, 500, 500] } }),
    });
    const result = await adapter.ground(request("signature canvas"));
    // 250-750 of 1000 → 25%-75% of the image → client box (360,225)-(1080,675).
    expect(result.clientBox).toEqual({ x: 360, y: 225, width: 720, height: 450 });
    expect(result.clientPoint).toEqual({ x: 720, y: 450 });
  });

  it("honors custom field paths", async () => {
    const adapter = new LiquidFusionAdapter(
      { ...lfConfig, bboxPath: "predictions.0.box", confidencePath: "predictions.0.score" },
      { fetch: stubFetch({ predictions: [{ box: [0, 0, 1000, 1000], score: 0.6 }] }) },
    );
    const result = await adapter.ground(request());
    expect(result.confidence).toBe(0.6);
    expect(result.clientBox).toEqual({ x: 0, y: 0, width: 1440, height: 900 });
  });
});
