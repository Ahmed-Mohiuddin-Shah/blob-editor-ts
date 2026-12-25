import { Brush, Eraser, Pentagon } from "lucide-react";
import type { MediaObject } from "../core/types.js";
import type { MaskToolMode } from "./EditorStage.js";
import { CheckField, RangeField } from "./controls.js";

export interface CutoutInspectorProps {
  obj: MediaObject;
  maskMode: MaskToolMode;
  brushSize: number;
  polygonPoints: number;
  onBrushSize: (size: number) => void;
  onOutline: (outline: MediaObject["outline"]) => void;
  onMaskMode: (mode: MaskToolMode) => void;
  onClearMask: () => void;
  onApplyPolygon: () => void;
  onCommit: () => void;
}

const MODES = [
  { id: "remove", label: "Erase", icon: Eraser },
  { id: "add", label: "Restore", icon: Brush },
  { id: "polygon", label: "Shape", icon: Pentagon },
] as const;

/** Images only: erase / restore / keep a shape, plus the sticker border. */
export function CutoutInspector(p: CutoutInspectorProps) {
  const { obj, maskMode } = p;
  const { outline } = obj;
  return (
    <>
      <div className="blob-segmented" role="group" aria-label="Cutout tool">
        {MODES.map(({ id, label, icon: Icon }) => (
          <button key={id} type="button" aria-pressed={maskMode === id} onClick={() => p.onMaskMode(maskMode === id ? null : id)}>
            <Icon size={18} strokeWidth={1.75} aria-hidden />
            {label}
          </button>
        ))}
      </div>
      {(maskMode === "add" || maskMode === "remove") && (
        <RangeField label="Brush size" min={4} max={120} value={p.brushSize} onChange={p.onBrushSize} />
      )}
      {maskMode === "polygon" && (
        <>
          <p className="blob-hint">Tap around the part you want to keep. You need at least 3 points.</p>
          <button type="button" className="blob-btn" disabled={p.polygonPoints < 3} onClick={p.onApplyPolygon}>
            Keep this shape
          </button>
        </>
      )}
      <CheckField
        checked={!!outline}
        onChange={(on) => {
          p.onOutline(on ? { color: "#ffffff", width: 8 } : null);
          p.onCommit();
        }}
      >
        White sticker border
      </CheckField>
      {outline && (
        <RangeField
          label="Border width"
          min={2}
          max={32}
          value={outline.width}
          onChange={(width) => p.onOutline({ ...outline, width })}
          onCommit={p.onCommit}
        />
      )}
      {/* Always here: appearing during a stroke would move the canvas under the finger. */}
      <button type="button" className="blob-btn" disabled={!obj.mask_asset_id} onClick={p.onClearMask}>
        Remove cutout
      </button>
    </>
  );
}
