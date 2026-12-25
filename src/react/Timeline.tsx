import type { CSSProperties } from "react";
import { Pause, Play } from "lucide-react";
import type { CompositionDocument, MediaObject } from "../core/types.js";

export interface TimelineProps {
  doc: CompositionDocument;
  playheadMs: number;
  onSeek: (ms: number) => void;
  onTrimPrimary: (startMs: number, endMs: number) => void;
  onResetTrim?: () => void;
  playing: boolean;
  onTogglePlay: () => void;
}

const MIN_CLIP_MS = 100;
const fmt = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

/** GIF/video: play, scrub and trim the start or end. */
export function Timeline({ doc, playheadMs, onSeek, onTrimPrimary, onResetTrim, playing, onTogglePlay }: TimelineProps) {
  if (doc.duration_ms <= 0) return null;
  const primary = doc.objects.find((o): o is MediaObject => o.type === "media");
  const keep = primary?.keep ?? { start_ms: 0, end_ms: doc.duration_ms };
  const at = keep.start_ms + playheadMs;
  return (
    <div className="blob-timeline" role="group" aria-label="Timeline">
      <button type="button" className="blob-icon-btn" onClick={onTogglePlay} aria-label={playing ? "Pause" : "Play"}>
        {playing ? <Pause size={20} strokeWidth={1.75} aria-hidden /> : <Play size={20} strokeWidth={1.75} aria-hidden />}
      </button>
      <input
        type="range"
        style={{ "--fill": `${(100 * Math.min(playheadMs, doc.duration_ms)) / doc.duration_ms}%` } as CSSProperties}
        min={0}
        max={doc.duration_ms}
        step={10}
        value={Math.min(playheadMs, doc.duration_ms)}
        onChange={(e) => onSeek(Number(e.target.value))}
        aria-label="Position"
        aria-valuetext={`${fmt(playheadMs)} of ${fmt(doc.duration_ms)}`}
      />
      <span className="blob-timeline-time">
        {fmt(playheadMs)} / {fmt(doc.duration_ms)}
      </span>
      <div className="blob-actions">
        <button type="button" className="blob-btn" disabled={playheadMs < 1 || keep.end_ms - at < MIN_CLIP_MS} onClick={() => onTrimPrimary(at, keep.end_ms)}>
          Start here
        </button>
        <button type="button" className="blob-btn" disabled={playheadMs < MIN_CLIP_MS || at >= keep.end_ms} onClick={() => onTrimPrimary(keep.start_ms, at)}>
          End here
        </button>
        {onResetTrim && (
          <button type="button" className="blob-btn" onClick={onResetTrim}>
            Reset trim
          </button>
        )}
      </div>
    </div>
  );
}
