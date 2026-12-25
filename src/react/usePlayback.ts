import { useEffect, useRef, useState } from "react";
import type { CompositionDocument, MediaObject } from "../core/index.js";
import type { AssetMap } from "./assets.js";

/** Playhead for GIF and video. A video's own clock leads while it plays, so sound stays in sync. */
export function usePlayback(doc: CompositionDocument | null, primary: MediaObject | undefined, assets: AssetMap) {
  const [playheadMs, setPlayhead] = useState(0);
  const [playing, setPlaying] = useState(false);
  const at = useRef(0);
  at.current = playheadMs;

  const duration = doc?.duration_ms ?? 0;
  const element = primary ? assets[primary.asset_id]?.image : undefined;
  const video = element instanceof HTMLVideoElement ? element : null;
  const muted = doc?.audio?.mute_source ?? false;
  const keepStart = primary?.keep?.start_ms ?? 0;

  useEffect(() => {
    if (video) video.muted = muted;
  }, [video, muted]);

  // A trim can leave the playhead past the new end.
  useEffect(() => {
    if (at.current > duration) setPlayhead(0);
  }, [duration]);

  useEffect(() => {
    if (!playing || duration <= 0) return;
    let raf = 0;
    let last = performance.now();
    if (video) {
      video.currentTime = (keepStart + at.current) / 1000;
      video.play().catch(() => setPlaying(false));
    }
    const tick = (now: number) => {
      const next = video ? Math.max(0, video.currentTime * 1000 - keepStart) : at.current + (now - last);
      last = now;
      if (next >= duration || video?.ended) {
        setPlaying(false);
        setPlayhead(0);
        return;
      }
      setPlayhead(next);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      video?.pause();
    };
  }, [playing, duration, video, keepStart]);

  return {
    playheadMs,
    playing,
    toggle: () => setPlaying((p) => !p),
    seek: (ms: number) => {
      setPlaying(false);
      setPlayhead(ms);
    },
  };
}
