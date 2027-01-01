/**
 * GIF decode + frame-at-t (browser + Node). Shared by React stage and encode.
 */

import { GifReader } from "omggif";
import { resolveMaxDurationMs } from "./types.js";

export type GifFrameCanvas = HTMLCanvasElement | OffscreenCanvas;

export interface DecodedGif {
  frames: GifFrameCanvas[];
  delaysMs: number[];
  totalMs: number;
  width: number;
  height: number;
}

function makeCanvas(w: number, h: number): GifFrameCanvas {
  if (typeof OffscreenCanvas !== "undefined") {
    return new OffscreenCanvas(w, h);
  }
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
}

function canvasFromRgba(w: number, h: number, rgba: Uint8ClampedArray): GifFrameCanvas {
  const c = makeCanvas(w, h);
  const ctx = c.getContext("2d") as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  if (!ctx) throw new Error("2d context unavailable");
  const img = ctx.createImageData(w, h);
  img.data.set(rgba);
  ctx.putImageData(img, 0, 0);
  return c;
}

function gifDelaysMs(reader: GifReader): number[] {
  // centiseconds; 0 → 100ms
  return Array.from({ length: reader.numFrames() }, (_, i) => Math.max(10, (reader.frameInfo(i).delay || 10) * 10));
}

/**
 * Composited frames in order, disposal handled (omggif blit).
 * Every yield is the same buffer: copy it before asking for the next frame.
 */
function* compositeFrames(reader: GifReader): Generator<Uint8ClampedArray, void> {
  const w = reader.width;
  const scratch = new Uint8ClampedArray(w * reader.height * 4);
  const prev = new Uint8ClampedArray(scratch.length);

  for (let i = 0; i < reader.numFrames(); i++) {
    const info = reader.frameInfo(i);
    prev.set(scratch);
    reader.decodeAndBlitFrameRGBA(i, scratch);
    yield scratch;

    const disposal = info.disposal;
    if (disposal === 2) {
      const { x, y, width: fw, height: fh } = info;
      for (let row = y; row < y + fh; row++) {
        for (let col = x; col < x + fw; col++) {
          const idx = (row * w + col) * 4;
          scratch[idx] = scratch[idx + 1] = scratch[idx + 2] = scratch[idx + 3] = 0;
        }
      }
    } else if (disposal === 3) {
      scratch.set(prev);
    }
  }
}

/** Decode animated GIF bytes into full composited frames + delays. */
export function decodeGifBytes(bytes: Uint8Array, maxDurationMs?: number): DecodedGif {
  const maxMs = resolveMaxDurationMs(maxDurationMs);
  const reader = new GifReader(bytes);
  const { width, height } = reader;
  const delaysMs = gifDelaysMs(reader);
  const frames: GifFrameCanvas[] = [];
  for (const rgba of compositeFrames(reader)) frames.push(canvasFromRgba(width, height, rgba));

  const rawTotal = delaysMs.reduce((a, b) => a + b, 0);
  const totalMs = Math.min(maxMs, Math.max(0, rawTotal));

  return { frames, delaysMs, totalMs, width, height };
}

/** Like decodeGifBytes + gifFrameAt, but only the latest frame is in memory. Fast when time moves forward. */
export function openGif(bytes: Uint8Array): { delaysMs: number[]; frameAt: (tMs: number) => GifFrameCanvas } {
  const reader = new GifReader(bytes);
  const delaysMs = gifDelaysMs(reader);
  let steps = compositeFrames(reader);
  let at = -1;
  let current: GifFrameCanvas | null = null;

  return {
    delaysMs,
    frameAt(tMs) {
      const want = gifFrameIndexAt(delaysMs, tMs);
      if (current && want === at) return current;
      if (want <= at) {
        steps = compositeFrames(reader);
        at = -1;
      }
      let rgba: Uint8ClampedArray | null = null;
      while (at < want) {
        rgba = steps.next().value ?? null;
        at++;
      }
      current = canvasFromRgba(reader.width, reader.height, rgba!);
      return current;
    },
  };
}

/** Index of the frame shown at a source time (loops within total delay sum). */
function gifFrameIndexAt(delaysMs: number[], tMs: number): number {
  if (delaysMs.length === 0) throw new Error("no gif frames");
  const total = delaysMs.reduce((a, b) => a + b, 0);
  if (delaysMs.length === 1 || total <= 0) return 0;
  let t = tMs % total;
  if (t < 0) t += total;
  let acc = 0;
  for (let i = 0; i < delaysMs.length; i++) {
    acc += delaysMs[i]!;
    if (t < acc) return i;
  }
  return delaysMs.length - 1;
}

/** Pick frame for source time (loops within total delay sum). */
export function gifFrameAt<T>(frames: T[], delaysMs: number[], tMs: number): T {
  if (frames.length === 0) throw new Error("no gif frames");
  if (frames.length === 1) return frames[0]!;
  const total = delaysMs.reduce((a, b) => a + b, 0);
  if (total <= 0) return frames[0]!;
  let t = tMs % total;
  if (t < 0) t += total;
  let acc = 0;
  for (let i = 0; i < frames.length; i++) {
    acc += delaysMs[i] ?? 0;
    if (t < acc) return frames[i]!;
  }
  return frames[frames.length - 1]!;
}
