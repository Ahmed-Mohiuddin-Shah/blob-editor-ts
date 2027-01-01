/**
 * Budgeted GIF encode (browser + Node). Shared by encodeComposition + prepareSourceMedia.
 * Optional dep: `gifenc`.
 */

import { GIF_ENCODE_MAX_EDGE, MAX_GIF_BYTES } from "./types.js";

type GifencMod = {
  GIFEncoder: () => {
    writeFrame: (i: Uint8Array, w: number, h: number, o: object) => void;
    finish: () => void;
    bytes: () => Uint8Array;
    bytesView: () => Uint8Array;
  };
  quantize: (d: Uint8Array, n: number) => number[][];
  applyPalette: (d: Uint8Array, p: number[][]) => Uint8Array;
};

let gifencMod: GifencMod | null = null;

async function loadGifenc(): Promise<GifencMod> {
  if (gifencMod) return gifencMod;
  try {
    const m = (await import("gifenc")) as GifencMod & { default?: GifencMod["GIFEncoder"] };
    gifencMod = {
      GIFEncoder: m.GIFEncoder ?? m.default!,
      quantize: m.quantize,
      applyPalette: m.applyPalette,
    };
    return gifencMod;
  } catch {
    throw new Error("GIF encode requires optional dependency `gifenc`");
  }
}

export type RgbaFrame = { data: Uint8Array; width: number; height: number };

/** Frames read one at a time, so a long animation need not be in memory. All the same size. */
export type FrameSource = { count: number; get: (i: number) => Promise<RgbaFrame> };

/** Nearest-neighbor downscale to fit maxEdge. */
export function downscaleRgba(frame: RgbaFrame, maxEdge: number): RgbaFrame {
  const { width: w, height: h, data } = frame;
  if (w <= maxEdge && h <= maxEdge) return frame;
  const scale = Math.min(maxEdge / w, maxEdge / h);
  const nw = Math.max(1, Math.round(w * scale));
  const nh = Math.max(1, Math.round(h * scale));
  const out = new Uint8Array(nw * nh * 4);
  for (let y = 0; y < nh; y++) {
    const sy = Math.min(h - 1, Math.floor((y + 0.5) * (h / nh)));
    for (let x = 0; x < nw; x++) {
      const sx = Math.min(w - 1, Math.floor((x + 0.5) * (w / nw)));
      const si = (sy * w + sx) * 4;
      const di = (y * nw + x) * 4;
      out[di] = data[si]!;
      out[di + 1] = data[si + 1]!;
      out[di + 2] = data[si + 2]!;
      out[di + 3] = data[si + 3]!;
    }
  }
  return { data: out, width: nw, height: nh };
}

/** Pixels from several frames, so the shared palette covers the full animation (not just frame 0). */
async function samplePixels(source: FrameSource, picked: number[]): Promise<Uint8Array> {
  const sampleStep = Math.max(1, Math.floor(picked.length / 8));
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (let i = 0; i < picked.length; i += sampleStep) {
    const { data } = await source.get(picked[i]!);
    chunks.push(data);
    total += data.length;
  }
  const merged = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    merged.set(c, off);
    off += c.length;
  }
  return merged;
}

/** null as soon as the GIF is certain to exceed maxBytes. */
async function encodeOnce(
  mod: GifencMod,
  source: FrameSource,
  picked: number[],
  sample: Uint8Array,
  delayCs: number,
  colors: number,
  maxBytes: number,
): Promise<Uint8Array | null> {
  const gif = mod.GIFEncoder();
  const palette = mod.quantize(sample, colors);
  for (const i of picked) {
    const f = await source.get(i);
    const index = mod.applyPalette(f.data, palette);
    gif.writeFrame(index, f.width, f.height, { palette, delay: delayCs * 10 }); // gifenc delay is ms
    if (gif.bytesView().byteLength >= maxBytes) return null; // the trailer adds one more byte
  }
  gif.finish();
  return gif.bytes();
}

/**
 * Encode RGBA frames as GIF under MAX_GIF_BYTES.
 * Downscales to ≤maxEdge (default GIF_ENCODE_MAX_EDGE), shared palette, then reduces colors / drops frames.
 */
export async function encodeGifUnderBudget(
  frames: RgbaFrame[],
  delayCs: number,
  maxBytes = MAX_GIF_BYTES,
  maxEdge: number = GIF_ENCODE_MAX_EDGE,
): Promise<Uint8Array> {
  const edge = Math.max(1, maxEdge);
  const working = frames.map((f) => downscaleRgba(f, edge));
  return encodeGifFromSource({ count: working.length, get: async (i) => working[i]! }, delayCs, maxBytes);
}

/** Same as encodeGifUnderBudget, for frames that are already the output size. */
export async function encodeGifFromSource(
  source: FrameSource,
  delayCs: number,
  maxBytes = MAX_GIF_BYTES,
): Promise<Uint8Array> {
  if (!source.count) throw new Error("encodeGifUnderBudget: no frames");
  const mod = await loadGifenc();

  let picked = Array.from({ length: source.count }, (_, i) => i);
  let delay = Math.max(1, delayCs);
  let sample = await samplePixels(source, picked);

  for (const colors of [256, 128, 64, 32]) {
    const bytes = await encodeOnce(mod, source, picked, sample, delay, colors, maxBytes);
    if (bytes) return bytes;
  }

  const originalTotalCs = delay * picked.length;
  while (picked.length > 1) {
    picked = picked.filter((_, i) => i % 2 === 0);
    delay = Math.max(1, Math.min(655, Math.round(originalTotalCs / picked.length)));
    sample = await samplePixels(source, picked);
    for (const colors of [64, 32]) {
      const bytes = await encodeOnce(mod, source, picked, sample, delay, colors, maxBytes);
      if (bytes) return bytes;
    }
  }

  const tiny = downscaleRgba(await source.get(picked[0]!), 256);
  const last = await encodeOnce(mod, { count: 1, get: async () => tiny }, [0], tiny.data, delay, 16, maxBytes);
  if (last) return last;
  throw new Error(`GIF encode exceeds ${maxBytes} bytes after budget reductions`);
}
