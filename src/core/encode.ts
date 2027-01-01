/**
 * Node-oriented composition encode (BLOB worker).
 * Do not import from browser bundles — use `blob-editor/encode`.
 *
 * Optional deps: `gifenc`, `ffmpeg-static` (falls back to `ffmpeg` on PATH).
 * Animated gif/video require a working `bytesResolver` (original file bytes).
 */

import { spawn } from "node:child_process";
import { mkdtemp, writeFile, readFile, rm, access, constants } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { EXPORT_SIZES } from "./sizes.js";
import {
  CANVAS_SIZE,
  MAX_GIF_BYTES,
  MAX_MUTED_VIDEO_GIF_BYTES,
  MAX_STILL_BYTES,
  MAX_VIDEO_BYTES,
  resolveMaxDurationMs,
  type AssetBytesResolver,
  type AssetResolver,
  type CompositionDocument,
  type EncodePayload,
  type MediaObject,
} from "./types.js";
import { renderFrame, renderMaskBlob } from "./render.js";
import { FrameStore } from "./frame-store.js";
import { openGif } from "./gif.js";
import { downscaleRgba, encodeGifFromSource } from "./gif-encode.js";
import { keepDurationMs, mapCompToSource } from "./timing.js";

const require = createRequire(import.meta.url);

async function blobToUint8(b: Blob): Promise<Uint8Array> {
  return new Uint8Array(await b.arrayBuffer());
}

async function canvasToPngBytes(c: HTMLCanvasElement | OffscreenCanvas): Promise<Uint8Array> {
  const maybeBuf = c as unknown as { toBuffer?: (m?: string) => Buffer };
  if (typeof maybeBuf.toBuffer === "function") {
    return new Uint8Array(maybeBuf.toBuffer("image/png"));
  }
  const blob =
    typeof OffscreenCanvas !== "undefined" && c instanceof OffscreenCanvas
      ? await c.convertToBlob({ type: "image/png" })
      : await new Promise<Blob>((resolve, reject) => {
          (c as HTMLCanvasElement).toBlob((b) => (b ? resolve(b) : reject(new Error("toBlob failed"))), "image/png");
        });
  return blobToUint8(blob);
}

async function canvasToBytes(
  c: HTMLCanvasElement | OffscreenCanvas,
  mime: string,
  quality?: number,
): Promise<Uint8Array> {
  const maybeBuf = c as unknown as { toBuffer?: (m?: string, o?: object) => Buffer };
  if (typeof maybeBuf.toBuffer === "function") {
    if (mime === "image/jpeg") return new Uint8Array(maybeBuf.toBuffer("image/jpeg", { quality: quality ?? 0.85 }));
    if (mime === "image/png") return new Uint8Array(maybeBuf.toBuffer("image/png"));
    // node-canvas has limited webp; fall through to toBlob when available
  }
  const blob =
    typeof OffscreenCanvas !== "undefined" && c instanceof OffscreenCanvas
      ? await c.convertToBlob({ type: mime, quality })
      : await new Promise<Blob>((resolve, reject) => {
          (c as HTMLCanvasElement).toBlob(
            (b) => (b ? resolve(b) : reject(new Error("toBlob failed"))),
            mime,
            quality,
          );
        });
  return blobToUint8(blob);
}

function hasAlpha(c: HTMLCanvasElement | OffscreenCanvas): boolean {
  const ctx = c.getContext("2d", { willReadFrequently: true }) as
    | CanvasRenderingContext2D
    | OffscreenCanvasRenderingContext2D
    | null;
  if (!ctx) return true;
  const { data } = ctx.getImageData(0, 0, Math.min(64, c.width), Math.min(64, c.height));
  for (let i = 3; i < data.length; i += 4) {
    if (data[i]! < 255) return true;
  }
  return false;
}

/** PNG if under budget; else WebP/JPEG quality ladder. */
async function encodeStillUnderBudget(
  c: HTMLCanvasElement | OffscreenCanvas,
): Promise<{ bytes: Uint8Array; mime: string }> {
  const png = await canvasToPngBytes(c);
  if (png.byteLength <= MAX_STILL_BYTES) return { bytes: png, mime: "image/png" };

  const alpha = hasAlpha(c);
  const qualities = [0.92, 0.8, 0.65, 0.5, 0.35];
  if (alpha) {
    for (const q of qualities) {
      try {
        const webp = await canvasToBytes(c, "image/webp", q);
        if (webp.byteLength <= MAX_STILL_BYTES) return { bytes: webp, mime: "image/webp" };
      } catch {
        /* webp unsupported */
      }
    }
  }
  for (const q of qualities) {
    const jpeg = await canvasToBytes(c, "image/jpeg", q);
    if (jpeg.byteLength <= MAX_STILL_BYTES) return { bytes: jpeg, mime: "image/jpeg" };
  }
  // Scale down and retry JPEG
  for (const edge of [768, 512, 384]) {
    const scaled = scaleCanvas(c, edge);
    for (const q of qualities) {
      const jpeg = await canvasToBytes(scaled, "image/jpeg", q);
      if (jpeg.byteLength <= MAX_STILL_BYTES) return { bytes: jpeg, mime: "image/jpeg" };
    }
  }
  throw new Error(`Still encode exceeds ${MAX_STILL_BYTES} bytes after budget reductions`);
}

function scaleCanvas(source: HTMLCanvasElement | OffscreenCanvas, size: number): HTMLCanvasElement | OffscreenCanvas {
  if (size === source.width && size === source.height) return source;
  const out =
    typeof OffscreenCanvas !== "undefined"
      ? new OffscreenCanvas(size, size)
      : Object.assign(document.createElement("canvas"), { width: size, height: size });
  const ctx = out.getContext("2d") as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(source as CanvasImageSource, 0, 0, size, size);
  return out;
}

function needsGif(doc: CompositionDocument): boolean {
  return doc.duration_ms > 0 && doc.objects.some((o) => o.type === "media" && o.kind === "gif");
}

function needsVideo(doc: CompositionDocument): boolean {
  return doc.duration_ms > 0 && doc.objects.some((o) => o.type === "media" && o.kind === "video");
}

/** Emit composed GIF for gif sources and as silent lightweight preview for video. */
function needsGifExport(doc: CompositionDocument): boolean {
  return needsGif(doc) || needsVideo(doc);
}

/** Rejects with what FFmpeg itself says went wrong. */
async function runFfmpeg(args: string[], ffmpegPath: string): Promise<void> {
  const { code, stderr } = await runFfmpegCapture(["-hide_banner", "-loglevel", "error", ...args], ffmpegPath);
  if (code === 0) return;
  const reason = stderr.trim().split("\n").slice(0, 3).join("; ").slice(0, 400);
  throw new Error(`ffmpeg exit ${code}${reason ? `: ${reason}` : ""}`);
}

/** Capture stderr (for duration probe). */
function runFfmpegCapture(args: string[], ffmpegPath: string): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath, args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    p.stderr?.on("data", (d: Buffer) => {
      stderr += d.toString();
    });
    p.on("error", reject);
    p.on("close", (code: number | null) => resolve({ code, stderr }));
  });
}

function resolveFfmpeg(): string {
  try {
    return require("ffmpeg-static") as string;
  } catch {
    return "ffmpeg";
  }
}

async function probeDurationSec(videoPath: string, ffmpeg: string): Promise<number | null> {
  const { stderr } = await runFfmpegCapture(["-i", videoPath], ffmpeg);
  const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr);
  if (!m) return null;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

/**
 * Some apps write "reserved" as the colour matrix. Players ignore it, but FFmpeg
 * refuses to convert such frames. Input options that read it as "not specified".
 */
async function colourFixArgs(videoPath: string, ffmpeg: string): Promise<string[]> {
  const { stderr } = await runFfmpegCapture(["-i", videoPath], ffmpeg);
  const codec = /Video: (h264|hevc)\b[^\n]*\((?:tv|pc), reserved\b/.exec(stderr)?.[1];
  return codec ? ["-bsf:v", `${codec}_metadata=matrix_coefficients=2`] : [];
}

async function probeHasAudioStream(videoPath: string, ffmpeg: string): Promise<boolean> {
  const { stderr } = await runFfmpegCapture(["-i", videoPath], ffmpeg);
  return /Stream #\d+:\d+.*Audio:/.test(stderr);
}

/** Unmuted video with an audio stream stays MP4; mute or a silent source takes the GIF matrix. */
async function encodeVideoAsMp4(
  doc: CompositionDocument,
  animated: Map<string, AnimatedSource>,
  ffmpeg: string,
): Promise<boolean> {
  if (!needsVideo(doc)) return false;
  if (doc.audio?.mute_source === true) return false;
  const primary = primaryMedia(doc);
  const src = primary && animated.get(primary.asset_id);
  if (!src || src.kind !== "video") return false;
  return probeHasAudioStream(src.path, ffmpeg);
}

async function loadPngBytes(bytes: Uint8Array): Promise<CanvasImageSource> {
  const blob = new Blob([Uint8Array.from(bytes)], { type: "image/png" });
  if (typeof createImageBitmap === "function") {
    return createImageBitmap(blob);
  }
  const b64 = Buffer.from(bytes).toString("base64");
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("png decode failed"));
    img.src = `data:image/png;base64,${b64}`;
  });
}

type GifSource = {
  kind: "gif";
  gif: ReturnType<typeof openGif>;
  keep: MediaObject["keep"];
};

type VideoSource = {
  kind: "video";
  path: string;
  /** FFmpeg options that must come before `-i path` when decoding pictures. */
  inputArgs: string[];
  keep: MediaObject["keep"];
  durationSec: number | null;
  /** The only decoded frame in memory; time moves forward, so older ones are never drawn again. */
  lastGood: CanvasImageSource | null;
  lastGoodMs: number | null;
};

type AnimatedSource = GifSource | VideoSource;

async function pngExistsNonEmpty(path: string): Promise<boolean> {
  try {
    await access(path, constants.R_OK);
    const buf = await readFile(path);
    return buf.byteLength > 0;
  } catch {
    return false;
  }
}

/**
 * Extract one video frame. Verifies PNG exists+nonempty; retries accurate seek,
 * EOF clamp, then last-good / t=0. Never treats exit 0 alone as success.
 */
async function extractVideoFrame(
  src: VideoSource,
  sourceMs: number,
  outPng: string,
  ffmpeg: string,
): Promise<CanvasImageSource> {
  if (src.durationSec == null) {
    src.durationSec = await probeDurationSec(src.path, ffmpeg);
  }

  const attempts: number[] = [sourceMs / 1000];
  if (src.durationSec != null && src.durationSec > 0) {
    const clamped = Math.max(0, src.durationSec - 0.05);
    if (sourceMs / 1000 > clamped) attempts.push(clamped);
  }
  attempts.push(0);

  const seen = new Set<string>();
  let reason: string | null = null;
  for (const seekSec of attempts) {
    const key = seekSec.toFixed(4);
    if (seen.has(key)) continue;
    seen.add(key);

    // 1) Fast input seek
    try {
      await runFfmpeg(
        ["-y", ...src.inputArgs, "-ss", String(seekSec), "-i", src.path, "-frames:v", "1", "-q:v", "2", outPng],
        ffmpeg,
      );
      if (await pngExistsNonEmpty(outPng)) {
        const frame = await loadPngBytes(new Uint8Array(await readFile(outPng)));
        src.lastGood = frame;
        return frame;
      }
    } catch (err) {
      reason ??= err instanceof Error ? err.message : String(err); // then try accurate
    }

    // 2) Accurate seek (-ss after -i)
    try {
      await runFfmpeg(
        ["-y", ...src.inputArgs, "-i", src.path, "-ss", String(seekSec), "-frames:v", "1", "-q:v", "2", outPng],
        ffmpeg,
      );
      if (await pngExistsNonEmpty(outPng)) {
        const frame = await loadPngBytes(new Uint8Array(await readFile(outPng)));
        src.lastGood = frame;
        return frame;
      }
    } catch {
      /* next */
    }
  }

  if (src.lastGood) return src.lastGood;

  throw new Error(
    `Could not read a picture from the video at ${Math.round(sourceMs)} ms: ${reason ?? "it has no frame there"}`,
  );
}

async function loadAnimatedSources(
  doc: CompositionDocument,
  bytesResolver: AssetBytesResolver,
  workDir: string,
  ffmpeg: string,
): Promise<Map<string, AnimatedSource>> {
  const map = new Map<string, AnimatedSource>();
  const media = doc.objects.filter((o): o is MediaObject => o.type === "media" && (o.kind === "gif" || o.kind === "video"));

  for (const obj of media) {
    const bytes = await bytesResolver(obj.asset_id);
    if (!bytes || bytes.byteLength === 0) {
      throw new Error(
        `encodeComposition requires bytesResolver to return bytes for animated asset "${obj.asset_id}" (${obj.kind})`,
      );
    }
    if (obj.kind === "gif") {
      map.set(obj.asset_id, { kind: "gif", gif: openGif(bytes), keep: obj.keep });
    } else {
      const ext = bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70 ? "mp4" : "bin";
      const path = join(workDir, `src_${obj.asset_id}.${ext}`);
      await writeFile(path, bytes);
      map.set(obj.asset_id, {
        kind: "video",
        path,
        inputArgs: await colourFixArgs(path, ffmpeg),
        keep: obj.keep,
        durationSec: null,
        lastGood: null,
        lastGoodMs: null,
      });
    }
  }
  return map;
}

async function frameAt(
  src: AnimatedSource,
  tMs: number,
  workDir: string,
  ffmpeg: string,
  assetId: string,
): Promise<CanvasImageSource | null> {
  const sourceT = src.keep ? mapCompToSource(src.keep, tMs) : tMs;
  if (sourceT == null) return null;

  if (src.kind === "gif") {
    const total = src.gif.delaysMs.reduce((a, b) => a + b, 0);
    return src.gif.frameAt(total > 0 ? Math.min(sourceT, Math.max(0, total - 1)) : 0);
  }

  const key = Math.round(sourceT);
  if (src.lastGood && src.lastGoodMs === key) return src.lastGood;
  const outPng = join(workDir, `v_${assetId}_${key}.png`);
  const frame = await extractVideoFrame(src, sourceT, outPng, ffmpeg);
  src.lastGoodMs = key;
  await rm(outPng, { force: true });
  return frame;
}

async function primarySourceSpanMs(
  doc: CompositionDocument,
  animated: Map<string, AnimatedSource>,
  ffmpeg: string,
): Promise<number | null> {
  const primary = primaryMedia(doc);
  if (!primary) return null;
  const src = animated.get(primary.asset_id);
  if (!src) return null;
  let span: number;
  if (src.kind === "gif") {
    span = src.gif.delaysMs.reduce((a, b) => a + b, 0);
  } else {
    if (src.durationSec == null) src.durationSec = await probeDurationSec(src.path, ffmpeg);
    span = src.durationSec != null && src.durationSec > 0 ? src.durationSec * 1000 : Number.POSITIVE_INFINITY;
  }
  if (src.keep) span = Math.min(span, keepDurationMs(src.keep));
  return Number.isFinite(span) ? span : null;
}

function timedResolver(
  frameResolver: AssetResolver,
  overlays: Map<string, CanvasImageSource | null>,
): AssetResolver {
  return async (assetId) => {
    if (overlays.has(assetId)) return overlays.get(assetId) ?? null;
    return frameResolver(assetId);
  };
}

async function buildOverlays(
  animated: Map<string, AnimatedSource>,
  tMs: number,
  workDir: string,
  ffmpeg: string,
): Promise<Map<string, CanvasImageSource | null>> {
  const overlays = new Map<string, CanvasImageSource | null>();
  for (const [id, src] of animated) {
    overlays.set(id, await frameAt(src, tMs, workDir, ffmpeg, id));
  }
  return overlays;
}

async function encodeSilentMp4(
  workDir: string,
  fps: number,
  durationSec: number,
  outPath: string,
  ffmpeg: string,
  crf: number,
  size: number,
): Promise<void> {
  const pattern = join(workDir, "f%05d.png");
  const args = [
    "-y",
    "-framerate",
    String(fps),
    "-i",
    pattern,
  ];
  if (size && size !== CANVAS_SIZE) {
    args.push("-vf", `scale=${size}:${size}`);
  }
  args.push(
    "-pix_fmt",
    "yuv420p",
    "-t",
    String(durationSec),
    "-c:v",
    "libx264",
    "-crf",
    String(crf),
    "-an",
    outPath,
  );
  await runFfmpeg(args, ffmpeg);
}

/** CRF ladder → mp4 ≤ MAX_VIDEO_BYTES. */
async function encodeMp4Ladder(
  workDir: string,
  fps: number,
  durationSec: number,
  ffmpeg: string,
  size: number,
  mux: ((silentMp4: string, outMp4: string) => Promise<boolean>) | null,
): Promise<{ bytes: Uint8Array; hasAudio: boolean }> {
  const silentMp4 = join(workDir, `silent_${size}.mp4`);
  const outMp4 = join(workDir, `out_${size}.mp4`);
  const crfs = [23, 28, 32, 36, 40];
  let videoBytes: Uint8Array | null = null;
  let muxedAudio = false;
  for (const crf of crfs) {
    await encodeSilentMp4(workDir, fps, durationSec, silentMp4, ffmpeg, crf, size);
    if (mux) {
      const ok = await mux(silentMp4, outMp4);
      if (ok) {
        videoBytes = new Uint8Array(await readFile(outMp4));
        muxedAudio = true;
      } else {
        videoBytes = new Uint8Array(await readFile(silentMp4));
        muxedAudio = false;
      }
    } else {
      videoBytes = new Uint8Array(await readFile(silentMp4));
      muxedAudio = false;
    }
    if (videoBytes.byteLength <= MAX_VIDEO_BYTES) break;
    videoBytes = null;
  }
  if (!videoBytes) {
    throw new Error(`Video encode exceeds ${MAX_VIDEO_BYTES} bytes after CRF ladder`);
  }
  return { bytes: videoBytes, hasAudio: muxedAudio };
}

async function muxAudio(
  silentMp4: string,
  videoSrc: VideoSource,
  primary: MediaObject,
  durationSec: number,
  outMp4: string,
  ffmpeg: string,
): Promise<boolean> {
  const keep = primary.keep;
  const aStart = (keep?.start_ms ?? 0) / 1000;
  try {
    await runFfmpeg(
      [
        "-y",
        "-i",
        silentMp4,
        "-ss",
        String(aStart),
        "-t",
        String(durationSec),
        "-i",
        videoSrc.path,
        "-map",
        "0:v:0",
        "-map",
        "1:a:0?",
        "-c:v",
        "copy",
        "-c:a",
        "aac",
        "-shortest",
        outMp4,
      ],
      ffmpeg,
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Encode composition derivatives for the BLOB worker.
 * Uses the same `renderFrame` contract as preview.
 * GIF/video frames come from `bytesResolver` (not host-decoded frameResolver).
 * When mute_source is false and the source has audio, muxes trimmed source audio onto the composed mp4.
 * Enforces still ≤2MB, GIF-source ≤3MB, muted/silent video GIF ≤12MB, video MP4 ≤12MB.
 *
 * Format matrix (chat 128 / thumbnail 256 / full 1024):
 * - image → stills in all three slots
 * - gif → GIF in all three slots (≤3MB; duration cap is host maxDurationMs, default 10s)
 * - video, mute_source true or no audio stream → GIF in all three slots (≤12MB; host video cap, often 20s)
 * - video, unmuted with an audio stream → GIF thumbnail, MP4 chat + full
 *
 * meta.firstFramePng is always a still first-frame PNG for WhatsApp OG (host-only).
 * Pass `opts.maxDurationMs` when the composition exceeds the default 10s cap.
 * Muted-video GIF that cannot fit 12MB fails; it does not fall back to the 3MB GIF-source budget.
 */
export async function encodeComposition(
  doc: CompositionDocument,
  frameResolver: AssetResolver,
  bytesResolver?: AssetBytesResolver,
  opts?: { maxDurationMs?: number },
): Promise<EncodePayload> {
  const maxMs = resolveMaxDurationMs(opts?.maxDurationMs);
  if (doc.duration_ms > maxMs) {
    throw new Error(`duration_ms exceeds ${maxMs}`);
  }

  const animatedNeeded = needsGifExport(doc);
  if (animatedNeeded && !bytesResolver) {
    throw new Error("encodeComposition requires bytesResolver for gif/video compositions");
  }

  const workDir = await mkdtemp(join(tmpdir(), "blob-enc-"));
  const ffmpeg = resolveFfmpeg();
  let hasAudio = false;

  try {
    const animated =
      animatedNeeded && bytesResolver
        ? await loadAnimatedSources(doc, bytesResolver, workDir, ffmpeg)
        : new Map<string, AnimatedSource>();

    const overlays0 = await buildOverlays(animated, 0, workDir, ffmpeg);
    const resolver0 = timedResolver(frameResolver, overlays0);

    const fullCanvas = await renderFrame(doc, 0, resolver0);
    const chatCanvas = scaleCanvas(fullCanvas, EXPORT_SIZES.chat);
    const thumbCanvas = scaleCanvas(fullCanvas, EXPORT_SIZES.thumbnail);

    const [chatEnc, thumbEnc, fullEnc] = await Promise.all([
      encodeStillUnderBudget(chatCanvas),
      encodeStillUnderBudget(thumbCanvas),
      encodeStillUnderBudget(fullCanvas),
    ]);

    let mask: Uint8Array | undefined;
    const maskBlob = await renderMaskBlob(doc, resolver0);
    if (maskBlob) mask = await blobToUint8(maskBlob);

    // First-frame still PNG for WhatsApp OG — never gif/mp4 (pre-ladder).
    const firstFramePng = await canvasToPngBytes(fullCanvas);

    const exports: EncodePayload["exports"] = {
      chat: chatEnc.bytes,
      thumbnail: thumbEnc.bytes,
      full: fullEnc.bytes,
      mask,
    };
    const mimeTypes: EncodePayload["meta"]["mimeTypes"] = {
      chat: chatEnc.mime,
      thumbnail: thumbEnc.mime,
      full: fullEnc.mime,
      mask: mask ? "image/png" : undefined,
    };

    const fps = doc.fps || 15;
    let duration = doc.duration_ms;
    if (animatedNeeded) {
      const span = await primarySourceSpanMs(doc, animated, ffmpeg);
      if (span != null && span > 0) duration = Math.min(duration, span);
    }

    if (duration > 0 && animatedNeeded) {
      const frameCount = Math.max(1, Math.ceil((duration / 1000) * fps));
      const asMp4 = await encodeVideoAsMp4(doc, animated, ffmpeg);
      const gifEdges = asMp4 ? [EXPORT_SIZES.thumbnail] : [EXPORT_SIZES.chat, EXPORT_SIZES.thumbnail, CANVAS_SIZE];
      const stores = new Map(gifEdges.map((edge) => [edge as number, new FrameStore(workDir, `g${edge}`)]));

      for (let i = 0; i < frameCount; i++) {
        // Prefer last frame not exactly on duration (exclusive trim / EOF)
        const t = Math.min(Math.max(0, duration - 1), (i / fps) * 1000);
        const overlays = await buildOverlays(animated, t, workDir, ffmpeg);
        const resolver = timedResolver(frameResolver, overlays);
        const canvas = await renderFrame(doc, t, resolver);
        const ctx = canvas.getContext("2d", { willReadFrequently: true }) as
          | CanvasRenderingContext2D
          | OffscreenCanvasRenderingContext2D
          | null;
        if (!ctx) throw new Error("2d context unavailable");
        const id = ctx.getImageData(0, 0, CANVAS_SIZE, CANVAS_SIZE);
        const full = { data: new Uint8Array(id.data.buffer), width: CANVAS_SIZE, height: CANVAS_SIZE };
        for (const [edge, store] of stores) await store.add(downscaleRgba(full, edge));
        if (asMp4) {
          await writeFile(join(workDir, `f${String(i).padStart(5, "0")}.png`), await canvasToPngBytes(canvas));
        }
      }

      const delayCs = Math.max(1, Math.round(100 / fps));
      const durationSec = frameCount / fps;
      const gifAt = (edge: number, maxBytes?: number) => encodeGifFromSource(stores.get(edge)!, delayCs, maxBytes);

      if (asMp4) {
        // Matrix: thumb GIF @256, chat+full MP4 @128/1024
        const thumbGif = await gifAt(EXPORT_SIZES.thumbnail);
        exports.thumbnail = thumbGif;
        mimeTypes.thumbnail = "image/gif";
        exports.gif = thumbGif;
        mimeTypes.gif = "image/gif";

        const primary = primaryMedia(doc);
        const videoSrc = primary && animated.get(primary.asset_id);
        const mux =
          videoSrc && videoSrc.kind === "video" && primary
            ? (silentMp4: string, outMp4: string) =>
                muxAudio(silentMp4, videoSrc, primary, durationSec, outMp4, ffmpeg)
            : null;

        const fullVid = await encodeMp4Ladder(
          workDir,
          fps,
          durationSec,
          ffmpeg,
          CANVAS_SIZE,
          mux,
        );
        const chatVid = await encodeMp4Ladder(
          workDir,
          fps,
          durationSec,
          ffmpeg,
          EXPORT_SIZES.chat,
          mux,
        );
        exports.full = fullVid.bytes;
        mimeTypes.full = "video/mp4";
        exports.chat = chatVid.bytes;
        mimeTypes.chat = "video/mp4";
        exports.video = fullVid.bytes;
        mimeTypes.video = "video/mp4";
        hasAudio = fullVid.hasAudio;
      } else if (needsGif(doc) || needsVideo(doc)) {
        // GIF source: ≤3MB. Muted / silent video: ≤12MB. Fail rather than fall back to 3MB.
        const gifBudget = needsVideo(doc) ? MAX_MUTED_VIDEO_GIF_BYTES : MAX_GIF_BYTES;
        const chatGif = await gifAt(EXPORT_SIZES.chat, gifBudget);
        const thumbGif = await gifAt(EXPORT_SIZES.thumbnail, gifBudget);
        const fullGif = await gifAt(CANVAS_SIZE, gifBudget);
        exports.chat = chatGif;
        mimeTypes.chat = "image/gif";
        exports.thumbnail = thumbGif;
        mimeTypes.thumbnail = "image/gif";
        exports.full = fullGif;
        mimeTypes.full = "image/gif";
        exports.gif = fullGif;
        mimeTypes.gif = "image/gif";
      }
    }

    return {
      document: doc,
      exports,
      meta: {
        background: doc.canvas.background,
        width: CANVAS_SIZE,
        height: CANVAS_SIZE,
        duration_ms: duration,
        has_audio: hasAudio,
        mimeTypes,
        firstFramePng,
      },
    };
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export function compositionNeedsAnimatedEncode(doc: CompositionDocument): boolean {
  return needsGif(doc) || needsVideo(doc);
}

export function primaryMedia(doc: CompositionDocument): MediaObject | undefined {
  return doc.objects.find((o): o is MediaObject => o.type === "media");
}

export type { EncodePayload, AssetBytesResolver };
