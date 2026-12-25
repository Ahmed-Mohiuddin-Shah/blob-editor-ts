/**
 * Mask geometry shared by stage, render and encode.
 *
 * A mask covers the whole source image (any resolution, same proportions) and never includes the
 * outline. Before 0.5 the exported mask was exactly crop-sized; those are still read as such.
 */
import type { CropRect, MediaObject } from "./types.js";

export type Size = { w: number; h: number };
export type Point = { x: number; y: number };
type Canvas = HTMLCanvasElement | OffscreenCanvas;
type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Longest mask edge. Undo keeps several masks, so full-resolution photos would use too much memory. */
export const MAX_MASK_EDGE = 2048;

/** Uses the DOM canvas when there is one: Konva and `toBlob` both need it. */
export function makeCanvas(w: number, h: number): Canvas {
  if (typeof document === "undefined") return new OffscreenCanvas(w, h);
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
}

export function context2d(c: Canvas): Ctx {
  const ctx = c.getContext("2d") as Ctx | null;
  if (!ctx) throw new Error("2d context unavailable");
  return ctx;
}

/** Pre-0.5 mask: exactly the size of the crop, and the crop is not the whole image. */
export function isLegacyMask(mask: Size, natural: Size, crop: CropRect | null | undefined): boolean {
  if (!crop) return false;
  if (mask.w === natural.w && mask.h === natural.h) return false;
  return mask.w === Math.max(1, Math.round(crop.width)) && mask.h === Math.max(1, Math.round(crop.height));
}

/** Part of the mask bitmap that covers `crop`. */
export function maskSourceRect(mask: Size, natural: Size, crop: CropRect | null | undefined): CropRect {
  if (!crop || isLegacyMask(mask, natural, crop)) return { x: 0, y: 0, width: mask.w, height: mask.h };
  const kx = mask.w / natural.w;
  const ky = mask.h / natural.h;
  return { x: crop.x * kx, y: crop.y * ky, width: crop.width * kx, height: crop.height * ky };
}

/** Rewrite a crop-sized mask in source space so later crop edits do not move it. */
export function expandLegacyMask(mask: CanvasImageSource, natural: Size, crop: CropRect): Canvas {
  const out = blankMask(natural);
  const ctx = context2d(out);
  const kx = out.width / natural.w;
  const ky = out.height / natural.h;
  ctx.clearRect(crop.x * kx, crop.y * ky, crop.width * kx, crop.height * ky);
  ctx.drawImage(mask, crop.x * kx, crop.y * ky, crop.width * kx, crop.height * ky);
  return out;
}

/** Canvas-space point → source-image pixel, undoing position, rotation, scale and crop. */
export function canvasToSource(media: MediaObject, natural: Size, p: Point): Point {
  const t = media.transform;
  const a = (-t.rotation * Math.PI) / 180;
  const dx = p.x - t.x;
  const dy = p.y - t.y;
  const lx = (dx * Math.cos(a) - dy * Math.sin(a)) / nonZero(t.scale_x);
  const ly = (dx * Math.sin(a) + dy * Math.cos(a)) / nonZero(t.scale_y);
  const crop = media.crop ?? { x: 0, y: 0, width: natural.w, height: natural.h };
  return { x: lx + crop.width / 2 + crop.x, y: ly + crop.height / 2 + crop.y };
}

function nonZero(v: number): number {
  return Math.abs(v) < 0.01 ? (v < 0 ? -0.01 : 0.01) : v;
}

function blankMask(natural: Size): Canvas {
  const k = Math.min(1, MAX_MASK_EDGE / Math.max(natural.w, natural.h));
  const c = makeCanvas(Math.max(1, Math.round(natural.w * k)), Math.max(1, Math.round(natural.h * k)));
  const ctx = context2d(c);
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, c.width, c.height);
  return c;
}

/** Fresh copy of `prev` (or a keep-everything mask), so undo can return to `prev`. */
export function cloneMask(prev: CanvasImageSource | null, natural: Size): Canvas {
  const c = blankMask(natural);
  if (prev) {
    const ctx = context2d(c);
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.drawImage(prev, 0, 0, c.width, c.height);
  }
  return c;
}

/** Paint one continuous stroke straight onto `mask`. Points and radius are in source pixels. */
export function paintMaskSegment(mask: Canvas, natural: Size, points: Point[], radius: number, mode: "add" | "remove"): void {
  if (!points.length) return;
  const ctx = context2d(mask);
  const k = mask.width / natural.w;
  ctx.save();
  ctx.globalCompositeOperation = mode === "add" ? "source-over" : "destination-out";
  ctx.fillStyle = ctx.strokeStyle = "#fff";
  ctx.lineCap = ctx.lineJoin = "round";
  ctx.lineWidth = radius * 2 * k;
  ctx.beginPath();
  if (points.length === 1) {
    ctx.arc(points[0]!.x * k, points[0]!.y * k, radius * k, 0, Math.PI * 2);
    ctx.fill();
  } else {
    points.forEach((p, i) => (i ? ctx.lineTo(p.x * k, p.y * k) : ctx.moveTo(p.x * k, p.y * k)));
    ctx.stroke();
  }
  ctx.restore();
}

/** Whole stroke on a new mask. */
export function drawMaskStroke(
  prev: CanvasImageSource | null,
  natural: Size,
  points: Point[],
  radius: number,
  mode: "add" | "remove",
): Canvas {
  const c = cloneMask(prev, natural);
  paintMaskSegment(c, natural, points, radius, mode);
  return c;
}

/** Keep only what is inside the closed polygon, on a new mask. */
export function drawMaskPolygon(prev: CanvasImageSource | null, natural: Size, points: Point[]): Canvas {
  const c = cloneMask(prev, natural);
  const ctx = context2d(c);
  const k = c.width / natural.w;
  ctx.globalCompositeOperation = "destination-in";
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  points.forEach((p, i) => (i ? ctx.lineTo(p.x * k, p.y * k) : ctx.moveTo(p.x * k, p.y * k)));
  ctx.closePath();
  ctx.fill();
  ctx.globalCompositeOperation = "source-over";
  return c;
}
