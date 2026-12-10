import { ValidationError } from "@sentinelqa/core";
import type { BoundingBox, GroundingRequest, GroundingResult, VisualGroundingAdapter } from "./contracts.js";
import { centerOf, modelToClientBox, normalizeBoxLayout } from "./coordinate.js";

/**
 * Deterministic visual grounding simulator (instructions §6 acceptance: "o
 * simulador determinista de coordenadas en CI"; §21: CI never depends on a
 * real model).
 *
 * Scripted responses mirror the SimulatedProvider semantics: a queue of
 * entries whose `match` accepts a request; unmatched entries are skipped;
 * `repeat: true` keeps serving an entry. The scripted box is expressed in the
 * simulator's configured space (default: normalized-1000 relative to the
 * screenshot image), so CI reproduces grounding deterministically.
 */

export interface SimulatedGroundingEntry {
  match?: {
    /** Substring the description must contain (case-insensitive). */
    descriptionIncludes?: string;
  };
  /**
   * Box in the simulator space. Either a fixed box or a function of the
   * request (dynamic scripting).
   */
  box?: BoundingBox | number[] | ((request: GroundingRequest, callIndex: number) => BoundingBox | number[]);
  /** Keep serving this entry after it matches. */
  repeat?: boolean;
  /** Simulated failure for this entry (consumes it). */
  failWith?: { message?: string };
  confidence?: number;
}

export interface SimulatedVisualAdapterOptions {
  id?: string;
  /** Coordinate space the scripted boxes live in (default normalized-1000). */
  space?: GroundingResult["space"];
  onCall?: (info: { description: string; matched: boolean }) => void;
}

export class SimulatedVisualAdapter implements VisualGroundingAdapter {
  readonly name: string;
  readonly calls: Array<{ description: string; matched: boolean }> = [];
  readonly #script: SimulatedGroundingEntry[];
  readonly #space: GroundingResult["space"];
  readonly #onCall: ((info: { description: string; matched: boolean }) => void) | undefined;
  #cursor = 0;

  constructor(script: SimulatedGroundingEntry[], options: SimulatedVisualAdapterOptions = {}) {
    this.name = options.id ?? "simulated-visual";
    this.#script = script;
    this.#space = options.space ?? "normalized-1000";
    this.#onCall = options.onCall;
  }

  async ground(request: GroundingRequest): Promise<GroundingResult> {
    const callIndex = this.calls.length;
    const entry = this.#consume(request, callIndex);
    this.calls.push({ description: request.description, matched: true });
    this.#onCall?.({ description: request.description, matched: true });

    if (entry.failWith !== undefined) {
      throw new ValidationError(entry.failWith.message ?? "Simulated visual grounding failure");
    }
    const raw = typeof entry.box === "function" ? entry.box(request, callIndex) : (entry.box ?? { x: 0, y: 0, width: 0, height: 0 });
    const layout = Array.isArray(raw) ? "xywh" : "xywh";
    const modelBox = normalizeBoxLayout(raw, layout);

    const clientBox = modelToClientBox(modelBox, this.#space, request.geometry, "xywh");
    return {
      modelBox,
      space: this.#space,
      clientBox,
      clientPoint: centerOf(clientBox),
      adapter: this.name,
      confidence: entry.confidence ?? null,
      raw: { simulated: true, box: modelBox },
    };
  }

  #consume(request: GroundingRequest, callIndex: number): SimulatedGroundingEntry {
    const needle = request.description.trim().toLowerCase();
    for (let index = this.#cursor; index < this.#script.length; index++) {
      const entry = this.#script[index]!;
      const match = entry.match;
      if (match !== undefined) {
        const includes = match.descriptionIncludes?.trim().toLowerCase();
        if (includes !== undefined && includes !== "" && !needle.includes(includes)) continue;
      }
      this.#cursor = entry.repeat === true ? index : index + 1;
      return entry;
    }
    void callIndex;
    throw new ValidationError(
      `SimulatedVisualAdapter: no scripted response for description "${request.description}"`,
    );
  }
}
