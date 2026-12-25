/** Small shared inputs so every inspector looks and behaves the same. */
import type { CSSProperties, ReactNode } from "react";

export function RangeField(p: {
  label: string;
  value: number;
  display?: string;
  min: number;
  max: number;
  step?: number;
  onChange: (v: number) => void;
  onCommit?: () => void;
}) {
  return (
    <label className="blob-field">
      <span className="blob-field-head">
        <span>{p.label}</span>
        <output>{p.display ?? Math.round(p.value)}</output>
      </span>
      <input
        type="range"
        style={{ "--fill": `${(100 * (Math.min(p.max, Math.max(p.min, p.value)) - p.min)) / (p.max - p.min)}%` } as CSSProperties}
        min={p.min}
        max={p.max}
        step={p.step ?? 1}
        value={Math.min(p.max, Math.max(p.min, p.value))}
        onChange={(e) => p.onChange(Number(e.target.value))}
        onPointerUp={p.onCommit}
        onKeyUp={p.onCommit}
        onBlur={p.onCommit}
        aria-label={p.label}
      />
    </label>
  );
}

export function ColorField(p: { label: string; value: string; fallback: string; onChange: (hex: string) => void; onCommit?: () => void }) {
  const value = /^#[0-9a-fA-F]{6}$/.test(p.value) ? p.value : p.fallback;
  return (
    <label className="blob-color">
      <span className="blob-swatch" style={{ background: value }}>
        <input
          type="color"
          value={value}
          onChange={(e) => p.onChange(e.target.value)}
          onBlur={p.onCommit}
          aria-label={p.label}
        />
      </span>
      {p.label}
    </label>
  );
}

export function CheckField(p: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode }) {
  return (
    <label className="blob-check">
      <input type="checkbox" checked={p.checked} onChange={(e) => p.onChange(e.target.checked)} />
      {p.children}
    </label>
  );
}
