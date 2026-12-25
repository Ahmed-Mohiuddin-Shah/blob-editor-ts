import { CANVAS_SIZE, type CompositionObject } from "../core/types.js";
import { RangeField } from "./controls.js";

export interface TransformInspectorProps {
  obj: CompositionObject;
  onChange: (patch: { scale_x?: number; scale_y?: number; rotation?: number }) => void;
  onCommit: () => void;
}

export function TransformInspector({ obj, onChange, onCommit }: TransformInspectorProps) {
  const scale = obj.transform.scale_x;
  // Small pictures start out enlarged, so they need more room above that.
  const longest = obj.type === "media" && obj.crop ? Math.max(obj.crop.width, obj.crop.height) : CANVAS_SIZE;
  const rotation = ((((obj.transform.rotation + 180) % 360) + 360) % 360) - 180;
  return (
    <>
      {/* Logarithmic: small sizes need finer steps than large ones. */}
      <RangeField
        label="Size"
        display={`${Math.round(scale * 100)}%`}
        min={Math.log(0.05)}
        max={Math.log(Math.max(10, (4 * CANVAS_SIZE) / longest))}
        step={0.01}
        value={Math.log(Math.max(0.05, scale))}
        onChange={(v) => onChange({ scale_x: Math.exp(v), scale_y: Math.exp(v) })}
        onCommit={onCommit}
      />
      <RangeField
        label="Rotation"
        display={`${Math.round(rotation)}°`}
        min={-180}
        max={180}
        value={rotation}
        onChange={(v) => onChange({ rotation: v })}
        onCommit={onCommit}
      />
    </>
  );
}
