import { describe, expect, it } from "vitest";
import { SimulatedVisualAdapter } from "./simulated.js";
import { VISUAL_DEPENDENT_TAG, isVisualDependent, markVisualDependent, unmarkVisualDependent } from "./marking.js";
import { pngDimensions, toRecordedElement, visualDependencyFor } from "./ground.js";
import { registerGroundedElement, type GroundedElementRegistry } from "./registry.js";
import type { GroundedDomElement, GroundedTarget, ScreenshotGeometry } from "./contracts.js";
import type { LocatedCandidate } from "@sentinelqa/elements";
import { parseTestIr, type TestIr } from "@sentinelqa/ir";

/**
 * Visual grounding unit tests: the deterministic CI simulator, the dependency
 * verdict (DOM-first policy), PNG dimension parsing and IR marking.
 */

const GEOMETRY: ScreenshotGeometry = {
  imageWidth: 1440,
  imageHeight: 900,
  viewportWidth: 1440,
  viewportHeight: 900,
  devicePixelRatio: 1,
  fullPage: false,
};

describe("SimulatedVisualAdapter", () => {
  it("grounds scripted descriptions deterministically", async () => {
    const adapter = new SimulatedVisualAdapter([
      { match: { descriptionIncludes: "signature canvas" }, box: { x: 250, y: 250, width: 500, height: 500 }, repeat: true },
    ]);
    const request = { description: "find the signature canvas", screenshot: new Uint8Array(), geometry: GEOMETRY };
    const first = await adapter.ground(request);
    const second = await adapter.ground(request);
    // normalized-1000 space: 250-750 → 25%-75% of the image.
    expect(first.clientBox).toEqual({ x: 360, y: 225, width: 720, height: 450 });
    expect(first.clientPoint).toEqual({ x: 720, y: 450 });
    expect(second.clientBox).toEqual(first.clientBox); // repeat: deterministic
    expect(adapter.calls).toHaveLength(2);
  });

  it("matches descriptions case-insensitively by substring", async () => {
    const adapter = new SimulatedVisualAdapter([{ match: { descriptionIncludes: "CANVAS" }, box: [0, 0, 100, 100] }]);
    const result = await adapter.ground({ description: "the Signature Canvas", screenshot: new Uint8Array(), geometry: GEOMETRY });
    expect(result.clientBox).toEqual({ x: 0, y: 0, width: 144, height: 90 });
  });

  it("skips non-matching entries (queue semantics)", async () => {
    const adapter = new SimulatedVisualAdapter([
      { match: { descriptionIncludes: "button" }, box: { x: 0, y: 0, width: 100, height: 100 } },
      { match: { descriptionIncludes: "canvas" }, box: { x: 500, y: 500, width: 500, height: 500 } },
    ]);
    const result = await adapter.ground({ description: "canvas area", screenshot: new Uint8Array(), geometry: GEOMETRY });
    expect(result.clientBox).toEqual({ x: 720, y: 450, width: 720, height: 450 });
  });

  it("throws when nothing is scripted for the description", async () => {
    const adapter = new SimulatedVisualAdapter([]);
    await expect(
      adapter.ground({ description: "unknown thing", screenshot: new Uint8Array(), geometry: GEOMETRY }),
    ).rejects.toThrow(/no scripted response/i);
  });

  it("supports simulated failures", async () => {
    const adapter = new SimulatedVisualAdapter([{ failWith: { message: "vision model down" }, repeat: true }]);
    await expect(
      adapter.ground({ description: "anything", screenshot: new Uint8Array(), geometry: GEOMETRY }),
    ).rejects.toThrow(/vision model down/);
  });

  it("dynamic boxes receive the request", async () => {
    const adapter = new SimulatedVisualAdapter([
      {
        box: (request) => ({ x: request.description.length * 10, y: 0, width: 100, height: 100 }),
        repeat: true,
      },
    ]);
    const result = await adapter.ground({ description: "ab", screenshot: new Uint8Array(), geometry: GEOMETRY });
    // Model space: x = 2 * 10 = 20 (normalized-1000) → client: 2% of 1440.
    expect(result.modelBox.x).toBe(20);
    expect(result.clientBox.x).toBeCloseTo(28.8);
  });
});

describe("visualDependencyFor (DOM-first policy)", () => {
  const canvasElement: GroundedDomElement = {
    tag: "canvas",
    role: null,
    accessibleName: null,
    testId: null,
    id: null,
    name: null,
    type: null,
    placeholder: null,
    text: null,
    attributes: {},
    box: { x: 0, y: 0, width: 100, height: 100 },
    inIframe: false,
  };

  it("requires coordinates for canvas regions without locators", () => {
    const dependency = visualDependencyFor(canvasElement, []);
    expect(dependency.required).toBe(true);
    expect(dependency.reason).toBe("canvas-region");
  });

  it("prefers DOM when stable candidates exist", () => {
    const buttonElement: GroundedDomElement = { ...canvasElement, tag: "button", testId: "login.submit" };
    const dependency = visualDependencyFor(buttonElement, [
      { candidate: { strategy: "testid", value: "login.submit" }, meta: { rank: 0, source: "ai" } },
    ]);
    expect(dependency.required).toBe(false);
  });

  it("requires coordinates when nothing is hittable", () => {
    const dependency = visualDependencyFor(null, []);
    expect(dependency.required).toBe(true);
    expect(dependency.reason).toBe("no-stable-locator");
  });

  it("requires coordinates for locator-less non-canvas elements", () => {
    const divElement: GroundedDomElement = { ...canvasElement, tag: "div" };
    const dependency = visualDependencyFor(divElement, []);
    expect(dependency.required).toBe(true);
    expect(dependency.reason).toBe("no-stable-locator");
  });
});

describe("pngDimensions", () => {
  /** Builds a minimal PNG header with the given dimensions. */
  function pngHeader(width: number, height: number): Uint8Array {
    const buffer = new Uint8Array(24);
    const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    signature.forEach((byte, index) => (buffer[index] = byte));
    // IHDR: length(4 bytes @8) + "IHDR"(4 @12) + width(4 @16) + height(4 @20)
    const view = new DataView(buffer.buffer);
    view.setUint32(16, width);
    view.setUint32(20, height);
    return buffer;
  }

  it("reads width/height from a PNG header", () => {
    expect(pngDimensions(pngHeader(1440, 900))).toEqual({ width: 1440, height: 900 });
    expect(pngDimensions(pngHeader(1, 1))).toEqual({ width: 1, height: 1 });
  });

  it("rejects non-PNG and truncated buffers", () => {
    expect(() => pngDimensions(new Uint8Array(24))).toThrow(/not a PNG/);
    expect(() => pngDimensions(new Uint8Array(4))).toThrow();
  });
});

describe("toRecordedElement", () => {
  it("maps the grounded element to the recorder shape", () => {
    const recorded = toRecordedElement({
      tag: "button",
      role: "button",
      accessibleName: "Sign in",
      testId: "login.submit",
      id: null,
      name: null,
      type: "submit",
      placeholder: null,
      text: "Sign in",
      attributes: { type: "submit" },
      box: { x: 0, y: 0, width: 10, height: 10 },
      inIframe: false,
    });
    expect(recorded.tag).toBe("button");
    expect(recorded.testId).toBe("login.submit");
    expect(recorded.accessibleName).toBe("Sign in");
    expect(recorded.value).toBeNull();
  });
});

describe("visual-dependent marking", () => {
  function baseIr(): TestIr {
    return parseTestIr({
      schemaVersion: "1",
      id: "TC-001",
      name: "Canvas signature",
      suite: "visual",
      requirements: [],
      priority: "medium",
      tags: ["canvas"],
      oracleMode: "characterization",
      variables: {},
      data: {},
      setup: [],
      steps: [{ kind: "navigate", target: "/#/profile" }],
      teardown: [],
      metadata: { generatedBy: "ai" },
    });
  }

  it("marks a test as visual-dependent (additive, validated)", () => {
    const marked = markVisualDependent(baseIr());
    expect(isVisualDependent(marked)).toBe(true);
    expect(marked.tags).toContain(VISUAL_DEPENDENT_TAG);
    expect(marked.metadata.notes).toContain("less reproducible");
    // The original is untouched.
    expect(isVisualDependent(baseIr())).toBe(false);
  });

  it("marking is idempotent", () => {
    const once = markVisualDependent(baseIr());
    const twice = markVisualDependent(once);
    expect(twice.tags.filter((tag) => tag === VISUAL_DEPENDENT_TAG)).toHaveLength(1);
  });

  it("unmarking removes the marker and cleans the note", () => {
    const marked = markVisualDependent(baseIr());
    const unmarked = unmarkVisualDependent(marked);
    expect(isVisualDependent(unmarked)).toBe(false);
    expect(unmarked.metadata.notes ?? "").not.toContain("less reproducible");
    expect(unmarked.tags).toEqual(["canvas"]);
  });

  it("marking never alters steps or assertions", () => {
    const ir = parseTestIr({
      ...baseIr(),
      steps: [
        { kind: "navigate", target: "/#/profile" },
        { kind: "assert", target: { url: true }, check: "contains", expected: "/profile", provenance: { source: "documented" } },
      ],
    });
    const marked = markVisualDependent(ir);
    expect(marked.steps).toEqual(ir.steps);
  });
});

describe("registerGroundedElement", () => {
  /** In-memory fake satisfying the structural registry interface. */
  function fakeRegistry(): GroundedElementRegistry & { rows: Array<Record<string, unknown>> } {
    const rows: Array<Record<string, unknown>> = [];
    return {
      rows,
      getByLogicalId(projectId, logicalId) {
        const row = rows.find((entry) => entry["projectId"] === projectId && entry["logicalId"] === logicalId);
        return row === undefined ? undefined : { id: String(row["id"]), candidates: row["candidates"] as LocatedCandidate[] };
      },
      create(input) {
        const row = { id: `el_${rows.length + 1}`, ...input };
        rows.push(row);
        return row;
      },
      update(id, patch) {
        const row = rows.find((entry) => entry["id"] === id);
        if (row !== undefined) Object.assign(row, patch);
        return row;
      },
    };
  }

  function target(overrides: Partial<GroundedTarget> = {}): GroundedTarget {
    return {
      description: "the signature canvas",
      grounding: {
        modelBox: { x: 0, y: 0, width: 100, height: 100 },
        space: "normalized-1000",
        clientBox: { x: 0, y: 0, width: 100, height: 100 },
        clientPoint: { x: 50, y: 50 },
        adapter: "simulated-visual",
        confidence: null,
        raw: null,
      },
      element: {
        tag: "canvas",
        role: null,
        accessibleName: null,
        testId: null,
        id: null,
        name: null,
        type: null,
        placeholder: null,
        text: null,
        attributes: {},
        box: { x: 0, y: 0, width: 100, height: 100 },
        inIframe: false,
      },
      candidates: [],
      logicalId: "profile.canvas",
      dependency: { required: true, reason: "canvas-region", explanation: "" },
      ...overrides,
    };
  }

  it("registers a locator-less target with an ai visual candidate", () => {
    const registry = fakeRegistry();
    const logicalId = registerGroundedElement(target(), { registry, projectId: "p1" });
    expect(logicalId).toBe("profile.canvas");
    expect(registry.rows).toHaveLength(1);
    const candidates = registry.rows[0]!["candidates"] as LocatedCandidate[];
    expect(candidates).toHaveLength(1);
    expect(candidates[0]!.candidate.strategy).toBe("ai");
    if (candidates[0]!.candidate.strategy === "ai") {
      expect(candidates[0]!.candidate.value.grounding).toBe("visual");
      expect(candidates[0]!.candidate.value.description).toBe("the signature canvas");
    }
  });

  it("registers DOM candidates when they exist", () => {
    const registry = fakeRegistry();
    const withDom = target({
      element: { ...(target().element as GroundedDomElement), tag: "button", testId: "target.button" },
      candidates: [{ candidate: { strategy: "testid", value: "target.button" }, meta: { rank: 0, source: "ai" } }],
      dependency: { required: false, reason: null, explanation: "" },
    });
    registerGroundedElement(withDom, { registry, projectId: "p1" });
    const candidates = registry.rows[0]!["candidates"] as LocatedCandidate[];
    expect(candidates[0]!.candidate.strategy).toBe("testid");
  });

  it("refreshes visual candidates on re-registration, keeping manual ones", () => {
    const registry = fakeRegistry();
    // Pre-existing element with a manual candidate.
    registry.create({
      projectId: "p1",
      logicalId: "profile.canvas",
      candidates: [{ candidate: { strategy: "css", value: "canvas.special" }, meta: { rank: 0, source: "manual" } }],
    });
    registerGroundedElement(target(), { registry, projectId: "p1" });
    expect(registry.rows).toHaveLength(1); // no duplicate created
    const candidates = registry.rows[0]!["candidates"] as LocatedCandidate[];
    expect(candidates).toHaveLength(2); // manual kept + visual added
    expect(candidates.some((located) => located.meta.source === "manual")).toBe(true);
    expect(candidates.some((located) => located.candidate.strategy === "ai")).toBe(true);
  });
});
