import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GIFEncoder, applyPalette, quantize } from "gifenc";
import { GifWriter } from "omggif";
import { encodeComposition } from "./encode.js";
import { FrameStore } from "./frame-store.js";
import { encodeGifFromSource, encodeGifUnderBudget, type RgbaFrame } from "./gif-encode.js";
import { decodeGifBytes, gifFrameAt, openGif, type GifFrameCanvas } from "./gif.js";
import { createFromSource, setMuteSource } from "./ops.js";

const ffmpeg = createRequire(import.meta.url)("ffmpeg-static") as string;

function noisyFrames(n: number, edge = 48): RgbaFrame[] {
  return Array.from({ length: n }, (_, i) => {
    const data = new Uint8Array(edge * edge * 4);
    for (let p = 0; p < data.length; p += 4) {
      data[p] = (i * 17 + p) % 256;
      data[p + 1] = (i * 31) % 256;
      data[p + 2] = (p / 4) % 256;
      data[p + 3] = 255;
    }
    return { data, width: edge, height: edge };
  });
}

/** 0.6.0: every attempt built to the end, all frames in memory. */
function encodeLikeBefore(frames: RgbaFrame[], delayCs: number, maxBytes: number): Uint8Array {
  const once = (working: RgbaFrame[], delay: number, colors: number) => {
    const gif = GIFEncoder();
    const step = Math.max(1, Math.floor(working.length / 8));
    const sample = Buffer.concat(working.filter((_, i) => i % step === 0).map((f) => f.data));
    const palette = quantize(new Uint8Array(sample), colors);
    for (const f of working) {
      gif.writeFrame(applyPalette(f.data, palette), f.width, f.height, { palette, delay: delay * 10 });
    }
    gif.finish();
    return gif.bytes();
  };
  for (const colors of [256, 128, 64, 32]) {
    const bytes = once(frames, delayCs, colors);
    if (bytes.byteLength <= maxBytes) return bytes;
  }
  let working = frames;
  while (working.length > 1) {
    working = working.filter((_, i) => i % 2 === 0);
    const delay = Math.round((delayCs * frames.length) / working.length);
    for (const colors of [64, 32]) {
      const bytes = once(working, delay, colors);
      if (bytes.byteLength <= maxBytes) return bytes;
    }
  }
  throw new Error("over budget");
}

const pixels = (c: GifFrameCanvas) =>
  Buffer.from((c.getContext("2d") as CanvasRenderingContext2D).getImageData(0, 0, c.width, c.height).data);

/** Small frames over a larger canvas, using every disposal mode. */
function makeDisposalGif(): Uint8Array {
  const buf = Buffer.alloc(8192);
  const w = new GifWriter(buf, 8, 8, { palette: [0xff0000, 0x00ff00, 0x0000ff, 0xffffff], loop: 0 });
  w.addFrame(0, 0, 8, 8, new Array(64).fill(0), { delay: 10, disposal: 1 });
  w.addFrame(1, 1, 4, 4, new Array(16).fill(1), { delay: 5, disposal: 2 });
  w.addFrame(3, 3, 4, 4, new Array(16).fill(2), { delay: 20, disposal: 3 });
  w.addFrame(0, 6, 2, 2, new Array(4).fill(3), { delay: 0, disposal: 0 });
  return new Uint8Array(buf.subarray(0, w.end()));
}

describe("GIF encode, one frame at a time", () => {
  it.each([1_000_000, 20_000, 9_000, 2_500])("gives the same bytes as before with a %i byte budget", async (maxBytes) => {
    const frames = noisyFrames(16);
    const bytes = await encodeGifUnderBudget(frames, 8, maxBytes, 48);
    expect(Buffer.compare(bytes, encodeLikeBefore(frames, 8, maxBytes))).toBe(0);
  });

  it("stops an attempt as soon as it is over budget", async () => {
    const frames = noisyFrames(64);
    let reads = 0;
    const source = { count: frames.length, get: async (i: number) => (reads++, frames[i]!) };
    await encodeGifFromSource(source, 8, 2_500);
    expect(reads).toBeLessThan(frames.length * 2);
  });
});

describe("openGif", () => {
  it("shows the same frames as decodeGifBytes, forwards and back", () => {
    const bytes = makeDisposalGif();
    const all = decodeGifBytes(bytes);
    const gif = openGif(bytes);
    expect(gif.delaysMs).toEqual(all.delaysMs);
    for (const t of [0, 0, 99, 100, 149, 150, 349, 350, 449, 120, 0, 400]) {
      expect(Buffer.compare(pixels(gif.frameAt(t)), pixels(gifFrameAt(all.frames, all.delaysMs, t)))).toBe(0);
    }
  });
});

describe("temp files", () => {
  const savedTmp = process.env.TMPDIR;
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "blob-test-"));
    process.env.TMPDIR = dir;
  });
  afterEach(async () => {
    if (savedTmp === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = savedTmp;
    await rm(dir, { recursive: true, force: true });
  });

  it("FrameStore returns exact pixels in a buffer of their own", async () => {
    // Big and tiny: Node pools small buffers, which gifenc would read wrongly.
    for (const edge of [2, 48, 300]) {
      const store = new FrameStore(dir, `e${edge}`);
      const frames = noisyFrames(3, edge);
      for (const f of frames) await store.add(f);
      expect(store.count).toBe(3);
      for (const i of [2, 0, 1]) {
        const got = await store.get(i);
        expect(Buffer.compare(got.data, frames[i]!.data)).toBe(0);
        expect(got.data.buffer.byteLength).toBe(edge * edge * 4);
      }
    }
  });

  it.each([true, false])("video (muted: %s) keeps no source frames, lets timers run and cleans up", async (muted) => {
    const src = join(dir, "src.mp4");
    const made = spawnSync(ffmpeg, [
      ...["-y", "-f", "lavfi", "-i", "testsrc2=s=64x64:r=4:d=0.5", "-f", "lavfi", "-i", "sine=d=1"],
      ...["-pix_fmt", "yuv420p", "-shortest", src],
    ]);
    expect(made.status).toBe(0);
    const mp4 = new Uint8Array(await readFile(src));
    await rm(src);

    let most = 0;
    let ticks = 0;
    const timer = setInterval(() => {
      ticks++;
      const files = readdirSync(dir, { recursive: true }).map(String);
      most = Math.max(most, files.filter((f) => /v_v1_\d+\.png$/.test(f)).length);
    }, 20);
    const doc = createFromSource("v1", 64, 64, "#000000", { kind: "video", durationMs: 500, fps: 4 });
    try {
      const result = await encodeComposition(setMuteSource(doc, muted), async () => null, async () => mp4);
      expect(result.meta.mimeTypes.full).toBe(muted ? "image/gif" : "video/mp4");
    } finally {
      clearInterval(timer);
    }
    expect(ticks).toBeGreaterThan(10);
    // Often 0: a frame can come and go between two checks. Kept frames would add up.
    expect(most).toBeLessThanOrEqual(1);
    expect(readdirSync(dir)).toEqual([]);
  }, 60_000);

  it.each(["h264", "hevc"])("encodes %s tagged with a reserved colour matrix", async (codec) => {
    const plain = join(dir, "plain.mp4");
    const tagged = join(dir, "tagged.mp4");
    const run = (...args: string[]) => expect(spawnSync(ffmpeg, ["-y", ...args]).status).toBe(0);
    const lib = codec === "h264" ? "libx264" : "libx265";
    run("-f", "lavfi", "-i", "testsrc2=s=64x64:r=4:d=0.5", "-pix_fmt", "yuv420p", "-c:v", lib, plain);
    run("-i", plain, "-c", "copy", "-bsf:v", `${codec}_metadata=matrix_coefficients=3`, tagged);
    const doc = createFromSource("v1", 64, 64, "#000000", { kind: "video", durationMs: 500, fps: 4 });
    const encode = async (file: string) => {
      const bytes = new Uint8Array(await readFile(file));
      return encodeComposition(doc, async () => null, async () => bytes);
    };
    const [want, got] = [await encode(plain), await encode(tagged)];
    expect(Buffer.compare(got.exports.full, want.exports.full)).toBe(0);
  }, 60_000);

  it("cleans up when an encode fails", async () => {
    const doc = createFromSource("v1", 64, 64, "#000000", { kind: "video", durationMs: 1000, fps: 4 });
    await expect(
      encodeComposition(doc, async () => null, async () => new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])),
    ).rejects.toThrow(/Could not read a picture from the video at 0 ms: ffmpeg exit \d+: .*Invalid data/);
    expect(readdirSync(dir)).toEqual([]);
  });
});
