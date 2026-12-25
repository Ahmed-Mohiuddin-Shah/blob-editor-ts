import type { ReactNode } from "react";
import { X } from "lucide-react";

export interface ToolPanelProps {
  toolId: string | null;
  title: string;
  onClose: () => void;
  children: ReactNode;
}

/** Settings for the active tool: beside the tools on wide layouts, a sheet above them on narrow ones. */
export function ToolPanel({ toolId, title, onClose, children }: ToolPanelProps) {
  if (!toolId) return null;
  return (
    <section className="blob-tool-panel" aria-label={title}>
      <div className="blob-tool-panel-head">
        <h2 className="blob-panel-title">{title}</h2>
        <button type="button" className="blob-icon-btn" onClick={onClose} aria-label={`Close ${title.toLowerCase()} settings`}>
          <X size={18} strokeWidth={1.75} aria-hidden />
        </button>
      </div>
      <div className="blob-tool-panel-body">{children}</div>
    </section>
  );
}
