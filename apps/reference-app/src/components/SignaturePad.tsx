import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

/**
 * Signature pad: a free-drawing canvas.
 *
 * Deliberately WITHOUT a data-testid: canvas drawing regions are the canonical
 * case for visual grounding (instructions Â§6) â€” the meaningful target is a
 * visual region, not a DOM node with a stable locator. Framework tests locate
 * it through screenshot + description.
 */
export function SignaturePad() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawing = useRef(false);
  const [hasInk, setHasInk] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null) return;
    const ctx = canvas.getContext("2d");
    if (ctx !== null) {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.strokeStyle = "#1f2937";
      ctx.lineWidth = 2;
      ctx.lineCap = "round";
    }
  }, []);

  const pointFromEvent = (event: { clientX: number; clientY: number }): { x: number; y: number } | null => {
    const canvas = canvasRef.current;
    if (canvas === null) return null;
    const rect = canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    drawing.current = true;
    const canvas = canvasRef.current;
    const ctx = canvas === null ? null : canvas.getContext("2d");
    const point = pointFromEvent(event);
    if (ctx !== null && point !== null) {
      ctx.beginPath();
      ctx.moveTo(point.x, point.y);
    }
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    if (!drawing.current) return;
    const canvas = canvasRef.current;
    const ctx = canvas === null ? null : canvas.getContext("2d");
    const point = pointFromEvent(event);
    if (ctx !== null && point !== null) {
      ctx.lineTo(point.x, point.y);
      ctx.stroke();
      setHasInk(true);
    }
  };

  const handlePointerUp = (): void => {
    drawing.current = false;
  };

  const clear = (): void => {
    const canvas = canvasRef.current;
    const ctx = canvas === null ? null : canvas.getContext("2d");
    if (ctx !== null && canvas !== null) {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      setHasInk(false);
    }
  };

  return (
    <section data-testid="profile.signature">
      <h2>Signature</h2>
      {/* No data-testid/role/aria-label on the canvas: deliberate visual
          grounding target with no reasonable DOM alternative (Â§6). */}
      <canvas
        ref={canvasRef}
        width={320}
        height={160}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={handlePointerUp}
        style={{ border: "1px solid #d0d5dd", borderRadius: 8, background: "#ffffff", touchAction: "none" }}
      />
      <p className="muted" data-testid="profile.signature-status">
        {hasInk ? "Signature captured" : "Draw your signature above"}
      </p>
      <button type="button" data-testid="profile.signature-clear" onClick={clear}>
        Clear
      </button>
    </section>
  );
}
