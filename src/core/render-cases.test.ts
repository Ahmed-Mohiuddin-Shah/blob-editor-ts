import { createCanvas, registerFont } from "canvas";
import { describe, expect, it } from "vitest";
import shared from "../../tests/render-cases.json";
import { renderFrame } from "./render.js";
import { validateDocument } from "./validate.js";

registerFont("fonts/Anton-Regular.ttf", { family: "Anton" });

type Asset = { kind: string; width: number; height: number; keep?: { x: number; y: number; width: number; height: number } };

function paint(a: Asset) {
  const c = createCanvas(a.width, a.height);
  const g = c.getContext("2d");
  const [w, h] = [a.width / 2, a.height / 2];
  if (a.keep) {
    g.fillStyle = "#fff";
    g.fillRect(a.keep.x, a.keep.y, a.keep.width, a.keep.height);
  } else {
    for (const [i, color] of ["#f00", "#0f0", "#00f", "#ff0"].entries()) {
      g.fillStyle = color;
      g.fillRect((i % 2) * w, i > 1 ? h : 0, w, h);
    }
  }
  return c as unknown as HTMLCanvasElement;
}

describe("render cases shared with the Flutter package", () => {
  it.each(shared.cases)("$name", async (c) => {
    const assets = c.assets as unknown as Record<string, Asset>;
    const out = await renderFrame(validateDocument(c.document), 0, (id) => (assets[id] ? paint(assets[id]) : null));
    const px = (out as HTMLCanvasElement).getContext("2d")!.getImageData(0, 0, 1024, 1024).data;
    for (const s of c.samples) {
      const got = [...px.slice((s.y * 1024 + s.x) * 4, (s.y * 1024 + s.x) * 4 + 4)];
      const off = s.rgba[3] === 0 ? got[3]! : Math.max(...got.map((v, i) => Math.abs(v - s.rgba[i]!)));
      expect(off, `(${s.x}, ${s.y}) was ${got}, expected ${s.rgba}`).toBeLessThan(12);
    }
    const ink = (c as { ink_centre?: { x: number; y: number; tolerance: number } }).ink_centre;
    if (ink) {
      let [l, t, r, b] = [1024, 1024, 0, 0];
      for (let y = 0; y < 1024; y++)
        for (let x = 0; x < 1024; x++)
          if (px[(y * 1024 + x) * 4 + 3]! > 40) [l, t, r, b] = [Math.min(l, x), Math.min(t, y), Math.max(r, x), Math.max(b, y)];
      expect(Math.abs((l + r) / 2 - ink.x)).toBeLessThan(ink.tolerance);
      expect(Math.abs((t + b) / 2 - ink.y)).toBeLessThan(ink.tolerance);
    }
  });
});
