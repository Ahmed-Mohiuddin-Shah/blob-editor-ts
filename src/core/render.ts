import {
  CANVAS_SIZE,
  type AssetResolver,
  type CompositionDocument,
  type CompositionObject,
  type MediaObject,
  type TextObject,
} from "./types.js";
import { EXPORT_SIZES, type ExportSizeName } from "./sizes.js";
import { isMemeFont, MEME_FONT_BASELINE, MEME_FONT_STACK } from "./fonts.js";
import { mapCompToSource } from "./timing.js";
import { maskSourceRect } from "./mask.js";

function makeCanvas(w: number, h: number): HTMLCanvasElement | OffscreenCanvas {
  if (typeof OffscreenCanvas !== "undefined") {
    return new OffscreenCanvas(w, h);
  }
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
}

function get2d(c: HTMLCanvasElement | OffscreenCanvas): CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D {
  const ctx = c.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("2d context unavailable");
  return ctx as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
}

export async function canvasToPngBlob(c: HTMLCanvasElement | OffscreenCanvas): Promise<Blob> {
  if (typeof OffscreenCanvas !== "undefined" && c instanceof OffscreenCanvas) {
    return c.convertToBlob({ type: "image/png" });
  }
  const maybeBuf = c as unknown as { toBuffer?: (m?: string) => Buffer };
  if (typeof maybeBuf.toBuffer === "function") {
    const buf = maybeBuf.toBuffer("image/png");
    return new Blob([Uint8Array.from(buf)], { type: "image/png" });
  }
  return new Promise((resolve, reject) => {
    (c as HTMLCanvasElement).toBlob((b) => (b ? resolve(b) : reject(new Error("toBlob failed"))), "image/png");
  });
}

export function naturalSize(img: CanvasImageSource): { w: number; h: number } {
  if ("naturalWidth" in img && (img as HTMLImageElement).naturalWidth) {
    return { w: (img as HTMLImageElement).naturalWidth, h: (img as HTMLImageElement).naturalHeight };
  }
  if ("videoWidth" in img && (img as HTMLVideoElement).videoWidth) {
    return { w: (img as HTMLVideoElement).videoWidth, h: (img as HTMLVideoElement).videoHeight };
  }
  return { w: (img as ImageBitmap).width, h: (img as ImageBitmap).height };
}

async function resolveImage(resolver: AssetResolver, assetId: string): Promise<CanvasImageSource | null> {
  return resolver(assetId);
}

function drawBackground(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  background: CompositionDocument["canvas"]["background"],
) {
  ctx.clearRect(0, 0, CANVAS_SIZE, CANVAS_SIZE);
  if (background === "transparent") return;
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, CANVAS_SIZE, CANVAS_SIZE);
}

/**
 * Crop + mask + sticker border for one media object. Stage, stills and encode all draw this.
 * `pad` is the extra space on every side that the border needs.
 */
export function composeMediaLayer(
  obj: MediaObject,
  img: CanvasImageSource,
  mask: CanvasImageSource | null,
): { canvas: HTMLCanvasElement | OffscreenCanvas; pad: number } {
  const nat = naturalSize(img);
  const crop = obj.crop ?? { x: 0, y: 0, width: nat.w, height: nat.h };
  const { width: sw, height: sh } = crop;

  const layer = makeCanvas(Math.max(1, Math.round(sw)), Math.max(1, Math.round(sh)));
  const lctx = get2d(layer);
  lctx.drawImage(img, crop.x, crop.y, sw, sh, 0, 0, sw, sh);

  if (mask) {
    const m = maskSourceRect(naturalSize(mask), nat, obj.crop);
    lctx.globalCompositeOperation = "destination-in";
    lctx.drawImage(mask, m.x, m.y, m.width, m.height, 0, 0, sw, sh);
    lctx.globalCompositeOperation = "source-over";
  }

  const w = obj.outline?.width ?? 0;
  if (!obj.outline || w <= 0) return { canvas: layer, pad: 0 };

  // Border = the layer stamped around rings, tinted, then the layer itself on top.
  const pad = Math.ceil(w);
  const outlined = makeCanvas(layer.width + pad * 2, layer.height + pad * 2);
  const octx = get2d(outlined);
  for (const radius of [w, (w * 2) / 3, w / 3]) {
    const steps = Math.max(8, Math.ceil((2 * Math.PI * radius) / 1.5));
    for (let i = 0; i < steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      octx.drawImage(layer as CanvasImageSource, pad + Math.cos(a) * radius, pad + Math.sin(a) * radius);
    }
  }
  octx.globalCompositeOperation = "source-in";
  octx.fillStyle = obj.outline.color;
  octx.fillRect(0, 0, outlined.width, outlined.height);
  octx.globalCompositeOperation = "source-over";
  octx.drawImage(layer as CanvasImageSource, pad, pad);
  return { canvas: outlined, pad };
}

async function drawMedia(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  obj: MediaObject,
  resolver: AssetResolver,
  tMs: number,
) {
  if (obj.keep) {
    if (mapCompToSource(obj.keep, tMs) == null) return;
  }

  const img = await resolveImage(resolver, obj.asset_id);
  if (!img) return;

  if ("currentTime" in img && obj.kind === "video") {
    const srcT = obj.keep ? mapCompToSource(obj.keep, tMs) : tMs;
    if (srcT != null) {
      const v = img as HTMLVideoElement;
      const sec = srcT / 1000;
      if (Math.abs(v.currentTime - sec) > 0.04) {
        v.currentTime = sec;
        await new Promise<void>((res) => {
          const done = () => {
            v.removeEventListener("seeked", done);
            res();
          };
          v.addEventListener("seeked", done);
          // Only for media that never reports "seeked"; a short wait would draw the wrong frame.
          setTimeout(done, 2000);
        });
      }
    }
  }

  let mask: CanvasImageSource | null = null;
  if (obj.mask_asset_id) {
    mask = await resolveImage(resolver, obj.mask_asset_id);
  }

  const crop = obj.crop;
  const nat = naturalSize(img);
  const sw = crop?.width ?? nat.w;
  const sh = crop?.height ?? nat.h;

  const { canvas: layer, pad } = composeMediaLayer(obj, img, mask);

  ctx.save();
  ctx.translate(obj.transform.x, obj.transform.y);
  ctx.rotate((obj.transform.rotation * Math.PI) / 180);
  ctx.scale(obj.transform.scale_x, obj.transform.scale_y);
  ctx.drawImage(layer as CanvasImageSource, -sw / 2 - pad, -sh / 2 - pad);
  ctx.restore();
}

export function textFont(obj: TextObject): string {
  return `${obj.font_size}px ${isMemeFont(obj.font) ? MEME_FONT_STACK : obj.font}`;
}

function drawText(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, obj: TextObject) {
  ctx.save();
  ctx.translate(obj.transform.x, obj.transform.y);
  ctx.rotate((obj.transform.rotation * Math.PI) / 180);
  ctx.scale(obj.transform.scale_x, obj.transform.scale_y);
  drawTextContent(ctx, obj);
  ctx.restore();
}

/** Text centred on the origin, before position/rotation/scale. The stage draws through this too. */
export function drawTextContent(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  obj: TextObject,
) {
  ctx.font = textFont(obj);
  ctx.textAlign = "center";
  // Browsers and server canvases disagree on where "middle" is, so place Anton's baseline directly.
  const meme = isMemeFont(obj.font);
  ctx.textBaseline = meme ? "alphabetic" : "middle";
  const y = meme ? obj.font_size * MEME_FONT_BASELINE : 0;
  if (obj.style.stroke_width > 0) {
    ctx.lineWidth = obj.style.stroke_width;
    ctx.strokeStyle = obj.style.stroke;
    ctx.lineJoin = "round";
    ctx.strokeText(obj.text, 0, y);
  }
  ctx.fillStyle = obj.style.fill;
  ctx.fillText(obj.text, 0, y);
}

async function drawObject(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  obj: CompositionObject,
  resolver: AssetResolver,
  tMs: number,
) {
  if (obj.type === "media") {
    await drawMedia(ctx, obj, resolver, tMs);
    return;
  }
  drawText(ctx, obj);
}

/** Render one frame at composition time tMs (shared draw contract). */
export async function renderFrame(
  doc: CompositionDocument,
  tMs: number,
  resolver: AssetResolver,
): Promise<HTMLCanvasElement | OffscreenCanvas> {
  const t = Math.max(0, Math.min(tMs, doc.duration_ms || 0));
  const canvas = makeCanvas(CANVAS_SIZE, CANVAS_SIZE);
  const ctx = get2d(canvas);
  drawBackground(ctx, doc.canvas.background);
  for (const obj of doc.objects) {
    await drawObject(ctx, obj, resolver, doc.duration_ms > 0 ? t : 0);
  }
  return canvas;
}

/** Render document at full 1024×1024 (poster / t=0). */
export async function renderFull(
  doc: CompositionDocument,
  resolver: AssetResolver,
): Promise<HTMLCanvasElement | OffscreenCanvas> {
  return renderFrame(doc, 0, resolver);
}

async function scalePng(source: HTMLCanvasElement | OffscreenCanvas, size: number): Promise<Blob> {
  if (size === CANVAS_SIZE) return canvasToPngBlob(source);
  const out = makeCanvas(size, size);
  const ctx = get2d(out);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source as CanvasImageSource, 0, 0, size, size);
  return canvasToPngBlob(out);
}

/** Preview ≡ export stills: one full render at t=0, then scale. */
export async function renderExports(
  doc: CompositionDocument,
  resolver: AssetResolver,
): Promise<{ chat: Blob; thumbnail: Blob; full: Blob }> {
  const full = await renderFull(doc, resolver);
  const [chat, thumbnail, fullBlob] = await Promise.all([
    scalePng(full, EXPORT_SIZES.chat),
    scalePng(full, EXPORT_SIZES.thumbnail),
    scalePng(full, EXPORT_SIZES.full),
  ]);
  return { chat, thumbnail, full: fullBlob };
}

export async function renderSize(
  doc: CompositionDocument,
  resolver: AssetResolver,
  size: ExportSizeName,
): Promise<Blob> {
  const full = await renderFull(doc, resolver);
  return scalePng(full, EXPORT_SIZES[size]);
}

/**
 * The first media object's cutout mask as a PNG in source space, or null when it has none.
 * White = keep, alpha carries the cut. The outline is not included; it lives in the document.
 */
export async function renderMaskBlob(
  doc: CompositionDocument,
  resolver: AssetResolver,
): Promise<Blob | null> {
  const media = doc.objects.find((o): o is MediaObject => o.type === "media");
  if (!media?.mask_asset_id) return null;
  const mask = await resolveImage(resolver, media.mask_asset_id);
  if (!mask) return null;
  const { w, h } = naturalSize(mask);
  const m = makeCanvas(w, h);
  get2d(m).drawImage(mask, 0, 0);
  return canvasToPngBlob(m);
}
