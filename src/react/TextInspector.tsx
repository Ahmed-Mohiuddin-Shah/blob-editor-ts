import type { TextObject } from "../core/types.js";
import { ColorField, RangeField } from "./controls.js";

export interface TextInspectorProps {
  obj: TextObject;
  onChange: (patch: { text?: string; font_size?: number; style?: Partial<TextObject["style"]> }) => void;
  /** Ends one undo step: slider released, field left. */
  onCommit: () => void;
}

export function TextInspector({ obj, onChange, onCommit }: TextInspectorProps) {
  return (
    <>
      <label className="blob-field">
        <span>Text</span>
        <input
          type="text"
          className="blob-text-input"
          value={obj.text}
          onChange={(e) => onChange({ text: e.target.value })}
          onBlur={onCommit}
          onKeyDown={(e) => {
            if (e.key === "Enter") onCommit();
          }}
        />
      </label>
      <RangeField label="Text size" min={24} max={220} value={obj.font_size} onChange={(v) => onChange({ font_size: v })} onCommit={onCommit} />
      <div className="blob-actions">
        <ColorField label="Fill" value={obj.style.fill} fallback="#ffffff" onChange={(fill) => onChange({ style: { fill } })} onCommit={onCommit} />
        <ColorField label="Outline" value={obj.style.stroke} fallback="#000000" onChange={(stroke) => onChange({ style: { stroke } })} onCommit={onCommit} />
      </div>
      <RangeField
        label="Outline width"
        min={0}
        max={24}
        value={obj.style.stroke_width}
        onChange={(v) => onChange({ style: { stroke_width: v } })}
        onCommit={onCommit}
      />
    </>
  );
}
