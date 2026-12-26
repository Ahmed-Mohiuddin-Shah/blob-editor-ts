/** Loading media into something the stage can draw, and turning it back into files on export. */
import {
  applyMask,
  canvasToPngBlob,
  collectAssetIds,
  decodeGifBytes,
  expandLegacyMask,
  isLegacyMask,
  newObjectId,
  removeObject,
  sniffHasAudioStream,
  type CompositionDocument,
  type ExportAsset,
  type GifFrameCanvas,
  type MediaKind,
  type MediaObject,
} from "../core/index.js";

export type StageImage = HTMLImageElement | HTMLVideoElement | HTMLCanvasElement;
export type GifAssetFrames = { frames: GifFrameCanvas[]; delaysMs: number[] };

export interface LoadedAsset {
  kind: MediaKind;
  image: StageImage;
  /** Second element for stills and previews, so rendering them does not move the stage's playhead. */
  renderVideo?: HTMLVideoElement;
  gif?: GifAssetFrames;
  width: number;
  height: number;
  durationMs: number;
  /** Video only. False when the source has no audio track. */
  hasAudio?: boolean;
  /** Missing for masks painted here; they are encoded on export. */
  blob?: Blob;
  dispose: () => void;
}

export type AssetMap = Record<string, LoadedAsset>;
export type AssetSource = Blob | string;
export type ResolveAsset = (assetId: string) => Promise<AssetSource | null> | AssetSource | null;

/** Shown to the user as is. */
export class MediaLoadError extends Error {}

/** Trust the bytes, not the name: hosts pass extension-less URLs and untyped blobs. */
export async function sniffKind(blob: Blob): Promise<MediaKind> {
  if (blob.type.startsWith("video/")) return "video";
  const head = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
  const ascii = String.fromCharCode(...head);
  if (ascii.startsWith("GIF8")) return "gif";
  if (ascii.slice(4, 8) === "ftyp" && !/avif|avis|mif1|hei|hev/.test(ascii.slice(8, 12))) return "video";
  if (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return "video";
  return "image";
}

async function toBlob(source: AssetSource): Promise<Blob> {
  if (typeof source !== "string") return source;
  const res = await fetch(source).catch(() => null);
  if (!res?.ok) throw new MediaLoadError("We couldn't download this file. Check your connection and try again.");
  return res.blob();
}

function decodeImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new MediaLoadError("This image couldn't be opened. Try a PNG, JPEG or WebP file."));
    img.src = url;
  });
}

function decodeVideo(url: string): Promise<HTMLVideoElement> {
  return new Promise((resolve, reject) => {
    const v = document.createElement("video");
    v.muted = true;
    v.playsInline = true;
    v.preload = "auto";
    v.onloadeddata = () => resolve(v);
    v.onerror = () => reject(new MediaLoadError("This video couldn't be opened. Try an MP4 file."));
    v.src = url;
  });
}

export function toHtmlCanvas(c: HTMLCanvasElement | OffscreenCanvas): HTMLCanvasElement {
  if (typeof OffscreenCanvas === "undefined" || !(c instanceof OffscreenCanvas)) return c as HTMLCanvasElement;
  const out = document.createElement("canvas");
  out.width = c.width;
  out.height = c.height;
  out.getContext("2d")!.drawImage(c, 0, 0);
  return out;
}

export async function loadAsset(source: AssetSource, maxDurationMs: number): Promise<LoadedAsset> {
  const blob = await toBlob(source);
  const kind = await sniffKind(blob);
  if (kind === "gif") {
    let g;
    try {
      g = decodeGifBytes(new Uint8Array(await blob.arrayBuffer()), maxDurationMs);
    } catch {
      throw new MediaLoadError("This GIF couldn't be opened. The file may be damaged.");
    }
    return {
      kind,
      blob,
      image: toHtmlCanvas(g.frames[0]!),
      gif: { frames: g.frames, delaysMs: g.delaysMs },
      width: g.width,
      height: g.height,
      durationMs: g.totalMs,
      dispose: () => {},
    };
  }
  const url = URL.createObjectURL(blob);
  const dispose = () => URL.revokeObjectURL(url);
  try {
    if (kind === "video") {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const [v, renderVideo] = await Promise.all([decodeVideo(url), decodeVideo(url)]);
      const sniffed = sniffHasAudioStream(bytes);
      return {
        kind,
        blob,
        image: v,
        renderVideo,
        width: v.videoWidth,
        height: v.videoHeight,
        durationMs: Number.isFinite(v.duration) ? Math.round(v.duration * 1000) : 3000,
        hasAudio: sniffed ?? true,
        dispose: () => {
          v.pause();
          dispose();
        },
      };
    }
    const img = await decodeImage(url);
    if (!img.naturalWidth) throw new MediaLoadError("This image has no size, so it can't be edited.");
    return { kind, blob, image: img, width: img.naturalWidth, height: img.naturalHeight, durationMs: 0, dispose };
  } catch (e) {
    dispose();
    throw e;
  }
}

export function maskAsset(canvas: HTMLCanvasElement | OffscreenCanvas): LoadedAsset {
  const c = toHtmlCanvas(canvas);
  return { kind: "image", image: c, width: c.width, height: c.height, durationMs: 0, dispose: () => {} };
}

export function disposeAll(assets: AssetMap): void {
  for (const a of Object.values(assets)) a.dispose();
}

/** Load every asset a saved document needs. `missing` lists the ids that could not be loaded. */
export async function loadDocumentAssets(
  doc: CompositionDocument,
  primarySource: AssetSource | undefined,
  resolveAsset: ResolveAsset | undefined,
  maxDurationMs: number,
): Promise<{ assets: AssetMap; missing: string[] }> {
  const primaryId = doc.objects.find((o): o is MediaObject => o.type === "media")?.asset_id;
  const assets: AssetMap = {};
  const missing: string[] = [];
  await Promise.all(
    collectAssetIds(doc).map(async (id) => {
      try {
        const source = id === primaryId && primarySource ? primarySource : await resolveAsset?.(id);
        if (!source) throw new MediaLoadError("missing");
        assets[id] = await loadAsset(source, maxDurationMs);
      } catch {
        missing.push(id);
      }
    }),
  );
  return { assets, missing };
}

/** Rewrite crop-sized masks saved before 0.5 so they stay put when the crop changes. */
export function upgradeMasks(doc: CompositionDocument, assets: AssetMap): CompositionDocument {
  let next = doc;
  for (const o of doc.objects) {
    if (o.type !== "media" || !o.mask_asset_id || !o.crop) continue;
    const src = assets[o.asset_id];
    const mask = assets[o.mask_asset_id];
    if (!src || !mask) continue;
    const natural = { w: src.width, h: src.height };
    if (!isLegacyMask({ w: mask.width, h: mask.height }, natural, o.crop)) continue;
    const id = newObjectId("mask");
    assets[id] = maskAsset(expandLegacyMask(mask.image, natural, o.crop));
    next = applyMask(next, o.id, id);
  }
  return next;
}

/** Drop what could not be loaded, for a user who chooses to continue without it. */
export function withoutAssets(doc: CompositionDocument, missing: string[]): CompositionDocument {
  let next = doc;
  for (const o of doc.objects) {
    if (o.type !== "media") continue;
    if (missing.includes(o.asset_id)) next = removeObject(next, o.id);
    else if (o.mask_asset_id && missing.includes(o.mask_asset_id)) next = applyMask(next, o.id, null);
  }
  return next;
}

export async function exportAssets(doc: CompositionDocument, assets: AssetMap): Promise<ExportAsset[]> {
  const out: ExportAsset[] = [];
  const add = async (id: string, role: ExportAsset["role"]) => {
    const a = assets[id];
    if (!a || out.some((x) => x.id === id)) return;
    const blob = a.blob ?? (await canvasToPngBlob(a.image as HTMLCanvasElement));
    out.push({ id, blob, kind: a.kind, role, width: a.width, height: a.height });
  };
  const media = doc.objects.filter((o): o is MediaObject => o.type === "media");
  for (const [i, o] of media.entries()) {
    await add(o.asset_id, i === 0 ? "primary" : "overlay");
    if (o.mask_asset_id) await add(o.mask_asset_id, "mask");
  }
  return out;
}
