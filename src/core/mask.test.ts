import { describe, expect, it } from "vitest";
import { createCanvas } from "canvas";
import { addMedia, applyMask, collectAssetIds, createFromSource, remapAssetIds, setOutline, updateCrop, updateTransform } from "./ops.js";
import { canvasToSource, drawMaskPolygon, drawMaskStroke, expandLegacyMask, maskSourceRect } from "./mask.js";
import { composeMediaLayer, renderFrame, renderMaskBlob } from "./render.js";
import type { MediaObject } from "./types.js";

type Any = any;
function solid(w: number, h: number, color = "#ff0000"): Any {
  const c = createCanvas(w, h);
  const x = c.getContext("2d");
  x.fillStyle = color;
  x.fillRect(0, 0, w, h);
  return c;
}
const alphaAt = (c: Any, x: number, y: number) => c.getContext("2d").getImageData(x, y, 1, 1).data[3];
const media = (d: { objects: unknown[] }, i = 0) => d.objects[i] as MediaObject;

describe("mask geometry", () => {
  it("samples a natural-size mask through the crop", () => {
    expect(maskSourceRect({ w: 200, h: 100 }, { w: 200, h: 100 }, { x: 100, y: 0, width: 100, height: 100 })).toEqual({
      x: 100, y: 0, width: 100, height: 100,
    });
  });
  it("samples a downscaled mask proportionally", () => {
    expect(maskSourceRect({ w: 100, h: 50 }, { w: 200, h: 100 }, { x: 40, y: 20, width: 120, height: 60 })).toEqual({
      x: 20, y: 10, width: 60, height: 30,
    });
  });
  it("stretches a legacy crop-sized mask over the crop", () => {
    expect(maskSourceRect({ w: 100, h: 60 }, { w: 200, h: 100 }, { x: 40, y: 20, width: 100, height: 60 })).toEqual({
      x: 0, y: 0, width: 100, height: 60,
    });
  });

  it("render: mask stays put when the image is cropped", async () => {
    // Keep only the right half of a 200x100 source, then crop to that half.
    const mask = createCanvas(200, 100);
    mask.getContext("2d").fillRect(100, 0, 100, 100);
    let doc = createFromSource("a", 200, 100);
    const id = doc.objects[0].id;
    doc = applyMask(doc, id, "m");
    doc = updateCrop(doc, id, { x: 100, y: 0, width: 100, height: 100 });
    doc = updateTransform(doc, id, { scale_x: 4, scale_y: 4 });
    const out = await renderFrame(doc, 0, (a) => (a === "a" ? solid(200, 100) : (mask as Any)));
    expect(alphaAt(out, 512 - 180, 512)).toBe(255);
    expect(alphaAt(out, 512 + 180, 512)).toBe(255);
  });

  it("expandLegacyMask moves a crop-sized mask into source space", () => {
    const legacy = createCanvas(50, 50);
    legacy.getContext("2d").fillRect(0, 0, 25, 50);
    const out = expandLegacyMask(legacy as Any, { w: 200, h: 100 }, { x: 100, y: 20, width: 50, height: 50 });
    expect([out.width, out.height]).toEqual([200, 100]);
    expect(alphaAt(out, 110, 40)).toBe(255);
    expect(alphaAt(out, 140, 40)).toBe(0);
    expect(alphaAt(out, 10, 10)).toBe(255); // outside the old crop stays kept
  });
});

describe("mask painting", () => {
  it("canvasToSource undoes rotation, scale and crop", () => {
    let doc = createFromSource("a", 200, 100);
    const id = doc.objects[0].id;
    doc = updateCrop(doc, id, { x: 50, y: 10, width: 100, height: 80 });
    doc = updateTransform(doc, id, { x: 500, y: 400, scale_x: 2, scale_y: 2, rotation: 90 });
    // Source (110,50) is +10 in x from the crop centre; rotated 90° that is +20 canvas y.
    const p = canvasToSource(media(doc), { w: 200, h: 100 }, { x: 500, y: 420 });
    expect(p.x).toBeCloseTo(110);
    expect(p.y).toBeCloseTo(50);
  });

  it("a stroke never changes the previous mask", () => {
    const before = solid(100, 100, "#fff");
    const after = drawMaskStroke(before, { w: 100, h: 100 }, [{ x: 10, y: 50 }, { x: 90, y: 50 }], 8, "remove");
    expect(alphaAt(before, 50, 50)).toBe(255);
    expect(alphaAt(after, 50, 50)).toBe(0); // gap between points is filled
    expect(alphaAt(after, 50, 80)).toBe(255);
  });

  it("polygon intersects the previous mask", () => {
    const out = drawMaskPolygon(null, { w: 100, h: 100 }, [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 100 }, { x: 0, y: 100 }]);
    expect(alphaAt(out, 25, 50)).toBe(255);
    expect(alphaAt(out, 75, 50)).toBe(0);
  });
});

describe("outline and exported mask", () => {
  it("pads the layer so an opaque image still gets a border", () => {
    let doc = createFromSource("a", 100, 100);
    doc = setOutline(doc, doc.objects[0].id, { color: "#ffffff", width: 8 });
    const { canvas, pad } = composeMediaLayer(media(doc), solid(100, 100), null);
    expect(pad).toBe(8);
    expect(canvas.width).toBe(116);
    const px = (canvas as Any).getContext("2d").getImageData(3, 58, 1, 1).data;
    expect([...px]).toEqual([255, 255, 255, 255]);
  });
  it("exports the raw mask without the outline, and nothing when uncut", async () => {
    let doc = createFromSource("a", 100, 100);
    const id = doc.objects[0].id;
    doc = setOutline(doc, id, { color: "#ffffff", width: 8 });
    expect(await renderMaskBlob(doc, () => solid(100, 100))).toBeNull();
    const mask = createCanvas(100, 100);
    mask.getContext("2d").fillRect(0, 0, 50, 100);
    doc = updateCrop(applyMask(doc, id, "m"), id, { x: 0, y: 0, width: 60, height: 60 });
    const blob = await renderMaskBlob(doc, (a) => (a === "m" ? (mask as Any) : solid(100, 100)));
    const { loadImage } = await import("canvas");
    const img = await loadImage(Buffer.from(await blob!.arrayBuffer()));
    expect([img.width, img.height]).toEqual([100, 100]);
  });
});

describe("asset ids", () => {
  it("collects each id once and remaps one to one", () => {
    let doc = createFromSource("local_a", 100, 100);
    doc = applyMask(doc, doc.objects[0].id, "mask_1");
    doc = addMedia(doc, { asset_id: "ov_1", kind: "image", naturalWidth: 10, naturalHeight: 10 });
    doc = addMedia(doc, { asset_id: "ov_1", kind: "image", naturalWidth: 10, naturalHeight: 10 });
    expect(collectAssetIds(doc)).toEqual(["local_a", "mask_1", "ov_1"]);
    const out = remapAssetIds(doc, { local_a: "1", mask_1: "2", ov_1: "3" });
    expect(collectAssetIds(out)).toEqual(["1", "2", "3"]);
    expect(media(doc).asset_id).toBe("local_a");
  });
});
