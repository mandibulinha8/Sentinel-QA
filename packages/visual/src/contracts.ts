import type { LocatedCandidate } from "@sentinelqa/elements";
import { z } from "zod";

/**
 * Visual grounding contracts (instructions §6).
 *
 * The visual model receives a screenshot + a textual description and returns
 * coordinates/bounding boxes. We NEVER assume a concrete model response
 * format: a configurable adapter normalizes any response into the common
 * {@link GroundingResult}. Vision complements the DOM — it never replaces it.
 */

// ---------------------------------------------------------------------------
// Geometry primitives
// ---------------------------------------------------------------------------

export interface Point {
  x: number;
  y: number;
}

export interface BoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The coordinate space a visual model emits. Configurable per adapter because
 * different models normalize differently (e.g. Qwen-VL uses 0–1000, some use
 * percentages, others absolute pixels).
 */
export const COORDINATE_SPACES = ["normalized-1000", "percent", "absolute-pixels"] as const;
export type CoordinateSpace = (typeof COORDINATE_SPACES)[number];

/** Everything needed to map image pixels back to browser client coordinates. */
export interface ScreenshotGeometry {
  imageWidth: number;
  imageHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  /** Device pixel ratio of the capture context. */
  devicePixelRatio: number;
  /** True for a full-page capture (image covers the whole scrollable height). */
  fullPage: boolean;
  /** Window scroll offsets (relevant for full-page captures). */
  scrollX?: number;
  scrollY?: number;
  /** Full document height in CSS pixels (required when fullPage is true). */
  documentHeight?: number;
}

// ---------------------------------------------------------------------------
// Grounding request / result
// ---------------------------------------------------------------------------

export interface GroundingRequest {
  /** Natural-language description of the element to locate. */
  description: string;
  /** Screenshot bytes (PNG) sent to the model. */
  screenshot: Uint8Array;
  /** Geometry of the capture (for coordinate reconciliation). */
  geometry: ScreenshotGeometry;
}

/** A grounding outcome normalized to the common structure. */
export interface GroundingResult {
  /** Bounding box in the model's native space (as reported). */
  modelBox: BoundingBox;
  space: CoordinateSpace;
  /** Bounding box converted to browser client (viewport) coordinates. */
  clientBox: BoundingBox;
  /** Center point in client coordinates (for elementFromPoint). */
  clientPoint: Point;
  /** Adapter that produced the result. */
  adapter: string;
  /** Model confidence when provided (0..1); null otherwise. */
  confidence: number | null;
  /** Raw provider response (kept for traceability/observability). */
  raw: unknown;
}

// ---------------------------------------------------------------------------
// Adapter interface (decoupled, configurable)
// ---------------------------------------------------------------------------

export interface VisualGroundingAdapter {
  readonly name: string;
  /** Locates the described element; returns the normalized result. */
  ground(request: GroundingRequest): Promise<GroundingResult>;
}

// ---------------------------------------------------------------------------
// DOM reconciliation outcome
// ---------------------------------------------------------------------------

/** Semantic identity of the DOM element found at the grounded point. */
export interface GroundedDomElement {
  tag: string;
  role: string | null;
  accessibleName: string | null;
  testId: string | null;
  id: string | null;
  name: string | null;
  type: string | null;
  placeholder: string | null;
  text: string | null;
  attributes: Record<string, string>;
  /** Client-space bounding box of the resolved element. */
  box: BoundingBox;
  /** True when the element lives inside a nested iframe (offsets applied). */
  inIframe: boolean;
}

/** Why a grounded target requires coordinate interaction (no DOM alternative). */
export const VISUAL_DEPENDENCY_REASONS = [
  "no-stable-locator",
  "canvas-region",
  "explicit-exception",
] as const;
export type VisualDependencyReason = (typeof VISUAL_DEPENDENCY_REASONS)[number];

export interface VisualDependency {
  required: boolean;
  reason: VisualDependencyReason | null;
  explanation: string;
}

/** Full pipeline outcome: grounding + DOM reconciliation + dependency verdict. */
export interface GroundedTarget {
  description: string;
  grounding: GroundingResult;
  /** DOM element found at the grounded point (null when nothing is there). */
  element: GroundedDomElement | null;
  /** Strict-priority locator candidates proposed for the resolved element. */
  candidates: LocatedCandidate[];
  /** Proposed logical id for the element (when identifiable). */
  logicalId: string | null;
  dependency: VisualDependency;
}

// ---------------------------------------------------------------------------
// Adapter configuration schemas (Zod-validated, no invented defaults)
// ---------------------------------------------------------------------------

/**
 * Field mapping describing where the bbox lives inside an arbitrary provider
 * response. Dot paths resolve into the parsed JSON; the adapter normalizes
 * whatever shape the model uses into {@link GroundingResult}.
 */
export const responseFieldMappingSchema = z.object({
  /** Dot path to the numeric array [x1,y1,x2,y2] or object bbox. */
  bbox: z.string().min(1),
  /** When the bbox is an array: its layout. Default "xywh" (x,y,width,height). */
  bboxLayout: z.enum(["xywh", "x1y1x2y2"]).default("xywh"),
  /** Dot path to a confidence value (optional). */
  confidence: z.string().min(1).optional(),
});
export type ResponseFieldMapping = z.infer<typeof responseFieldMappingSchema>;

/** Configuration for the generic normalizing HTTP adapter. */
export const genericAdapterConfigSchema = z.object({
  name: z.string().min(1).default("generic"),
  /** Endpoint URL (POST) receiving the grounding request. */
  url: z.string().min(1),
  /** Coordinate space the model emits. */
  space: z.enum(COORDINATE_SPACES).default("absolute-pixels"),
  /** How to serialize the request body (image as base64/data-url/raw). */
  request: z
    .object({
      imageField: z.string().min(1),
      descriptionField: z.string().min(1),
      imageEncoding: z.enum(["base64", "data-url", "raw"]),
    })
    .optional(),
  /** Where the bbox lives in the response. */
  response: responseFieldMappingSchema,
  /** Optional bearer token resolved from an environment variable. */
  bearerTokenEnv: z.string().min(1).optional(),
  timeoutMs: z.number().int().positive().default(30_000),
});
export type GenericAdapterConfig = z.infer<typeof genericAdapterConfigSchema>;

/** Liquid Fusion-specific configuration (a generic adapter preset). */
export const liquidFusionConfigSchema = z.object({
  name: z.string().min(1).default("liquid-fusion"),
  url: z.string().min(1),
  /** Liquid Fusion normalizes to 0–1000 by default; configurable. */
  space: z.enum(COORDINATE_SPACES).default("normalized-1000"),
  imageField: z.string().min(1).default("image"),
  descriptionField: z.string().min(1).default("prompt"),
  /** Response bbox path + layout for Liquid Fusion's shape. */
  bboxPath: z.string().min(1).default("result.bbox"),
  bboxLayout: z.enum(["xywh", "x1y1x2y2"]).default("xywh"),
  confidencePath: z.string().min(1).optional(),
  bearerTokenEnv: z.string().min(1).optional(),
  timeoutMs: z.number().int().positive().default(30_000),
});
export type LiquidFusionConfig = z.infer<typeof liquidFusionConfigSchema>;
