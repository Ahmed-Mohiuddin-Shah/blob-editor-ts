import type { CropRect, MediaObject } from "../core/types.js";
import { RangeField } from "./controls.js";

export interface CropInspectorProps {
  obj: MediaObject;
  naturalW: number;
  naturalH: number;
  onChange: (crop: CropRect) => void;
  onCommit: () => void;
}

/** Each slider moves one edge and leaves the other three alone, like the handles on the stage. */
export function CropInspector({ obj, naturalW, naturalH, onChange, onCommit }: CropInspectorProps) {
  const c = obj.crop ?? { x: 0, y: 0, width: naturalW, height: naturalH };
  const edges = { left: c.x, top: c.y, right: naturalW - c.x - c.width, bottom: naturalH - c.y - c.height };
  const min = Math.min(8, naturalW, naturalH);
  const set = (edge: keyof typeof edges, v: number) => {
    const n = { ...edges, [edge]: v };
    onChange({ x: n.left, y: n.top, width: naturalW - n.left - n.right, height: naturalH - n.top - n.bottom });
  };
  const row = (label: string, edge: keyof typeof edges, total: number, opposite: number) => (
    <RangeField
      label={label}
      display={`${Math.round((edges[edge] / total) * 100)}%`}
      min={0}
      max={Math.max(0, total - opposite - min)}
      value={edges[edge]}
      onChange={(v) => set(edge, v)}
      onCommit={onCommit}
    />
  );
  return (
    <>
      <p className="blob-hint">Drag the handles on the picture, or trim each side here.</p>
      {row("Left", "left", naturalW, edges.right)}
      {row("Right", "right", naturalW, edges.left)}
      {row("Top", "top", naturalH, edges.bottom)}
      {row("Bottom", "bottom", naturalH, edges.top)}
      <button
        type="button"
        className="blob-btn"
        onClick={() => {
          onChange({ x: 0, y: 0, width: naturalW, height: naturalH });
          onCommit();
        }}
      >
        Reset crop
      </button>
    </>
  );
}
