import type { ReactNode } from "react";
import { ArrowLeft, Redo2, Undo2 } from "lucide-react";

export interface EditorHeaderProps {
  onUndo: () => void;
  onRedo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  onExport: () => void;
  onCancel?: () => void;
  exporting: boolean;
  /** Shown beside the back button, e.g. the sticker's name or a name field. */
  title?: ReactNode;
  /** Extra controls before the main button. */
  actions?: ReactNode;
  exportLabel?: string;
  cancelLabel?: string;
  exportDisabled?: boolean;
}

/** Back, title, undo, redo and the main action. */
export function EditorHeader(p: EditorHeaderProps) {
  return (
    <div className="blob-editor-header">
      {p.onCancel && (
        <button type="button" className="blob-icon-btn" onClick={p.onCancel} aria-label={p.cancelLabel ?? "Back"}>
          <ArrowLeft size={20} strokeWidth={1.75} aria-hidden />
        </button>
      )}
      <div className="blob-editor-title">{p.title}</div>
      {p.actions}
      <button type="button" className="blob-icon-btn" disabled={!p.canUndo} onClick={p.onUndo} aria-label="Undo">
        <Undo2 size={20} strokeWidth={1.75} aria-hidden />
      </button>
      <button type="button" className="blob-icon-btn" disabled={!p.canRedo} onClick={p.onRedo} aria-label="Redo">
        <Redo2 size={20} strokeWidth={1.75} aria-hidden />
      </button>
      <button
        type="button"
        className={`blob-btn blob-btn-primary${p.exporting ? " is-busy" : ""}`}
        onClick={p.onExport}
        disabled={p.exporting || p.exportDisabled}
        aria-busy={p.exporting || undefined}
      >
        {p.exportLabel ?? "Export"}
      </button>
    </div>
  );
}
