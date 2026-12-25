import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { createCanvas } from "canvas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addMedia, applyMask, createFromSource, findObject, updateCrop, type CompositionDocument, type ExportPayload, type MediaObject } from "../core/index.js";
import { useCompositionEditor, type CompositionEditorOptions } from "./useCompositionEditor.js";
import { useHistory } from "./useHistory.js";
import { PrintLayout } from "./PrintLayout.js";
import { BlobEditor } from "./BlobEditor.js";

// jsdom does not decode images; stand in canvases whose size is carried in the blob.
vi.mock("./assets.js", async (orig) => {
  const real = await orig<typeof import("./assets.js")>();
  const loadAsset = async (src: Blob | string) => {
    const text = typeof src === "string" ? src : await src.text();
    if (text === "bad") throw new real.MediaLoadError("This image couldn't be opened.");
    const [w, h] = text.split("x").map(Number) as [number, number];
    const c = createCanvas(w, h);
    c.getContext("2d").fillRect(0, 0, w, h);
    return { kind: "image" as const, image: c as never, width: w, height: h, durationMs: 0, blob: src as Blob, dispose: () => {} };
  };
  return {
    ...real,
    loadAsset,
    loadDocumentAssets: async (doc: CompositionDocument, primary: Blob | undefined, resolve?: (id: string) => Blob | null) => {
      const { collectAssetIds } = await import("../core/index.js");
      const assets: Record<string, unknown> = {};
      const missing: string[] = [];
      for (const [i, id] of collectAssetIds(doc).entries()) {
        const s = i === 0 && primary ? primary : resolve?.(id);
        if (s) assets[id] = await loadAsset(s);
        else missing.push(id);
      }
      return { assets, missing };
    },
  };
});
if (!Blob.prototype.text) {
  Blob.prototype.text = async function () {
    return new TextDecoder().decode(await this.arrayBuffer());
  };
}
const img = (w: number, h = w) => new Blob([`${w}x${h}`], { type: "image/png" });
const alpha = (a: unknown, x: number, y: number) => (a as HTMLCanvasElement).getContext("2d")!.getImageData(x, y, 1, 1).data[3];

beforeEach(() => {
  let n = 0;
  URL.createObjectURL = vi.fn(() => `blob:${n++}`);
  URL.revokeObjectURL = vi.fn();
  window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never;
  globalThis.ResizeObserver = class { observe() {} disconnect() {} unobserve() {} } as never;
});
afterEach(cleanup);

describe("useHistory", () => {
  it("joins one gesture into one step and keeps separate gestures apart", () => {
    const { result } = renderHook(() => useHistory<number>(0));
    act(() => { result.current.update(1, "drag"); result.current.update(2, "drag"); result.current.commit(); });
    act(() => { result.current.update(3, "drag"); });
    act(() => result.current.undo());
    expect(result.current.present).toBe(2);
    act(() => result.current.undo());
    expect(result.current.present).toBe(0);
    expect(result.current.canUndo).toBe(false);
    act(() => { result.current.redo(); result.current.redo(); });
    expect(result.current.present).toBe(3);
  });
});

function setup(over: Partial<CompositionEditorOptions> = {}) {
  const onExport = vi.fn<(p: ExportPayload) => void>();
  const opts = { sourceAsset: img(100), maxMs: 10_000, onExport, ...over } as CompositionEditorOptions;
  const h = renderHook(() => useCompositionEditor(opts), { wrapper: StrictMode });
  return { ...h, onExport };
}
const ready = (r: { current: ReturnType<typeof useCompositionEditor> }) => waitFor(() => expect(r.current.status.state).toBe("ready"));
const medias = (d: CompositionDocument) => d.objects.filter((o): o is MediaObject => o.type === "media");

describe("composition editor", () => {
  it("exports every image under its own id", async () => {
    const { result, onExport } = setup();
    await ready(result);
    const overlay = img(40, 20);
    await act(() => result.current.addImage(overlay));
    await act(() => result.current.exportNow());
    const p = onExport.mock.calls[0]![0];
    const [a, b] = medias(p.document);
    expect(a!.asset_id).not.toBe(b!.asset_id);
    expect(p.assets.map((x) => [x.id, x.role, x.width])).toEqual([[a!.asset_id, "primary", 100], [b!.asset_id, "overlay", 40]]);
    expect(p.assets[1]!.blob).toBe(overlay);
  });

  it("undo brings back the pixels before a brush stroke", async () => {
    const { result } = setup();
    await ready(result);
    const maskOf = () => { const id = result.current.primary!.mask_asset_id; return id ? result.current.assets[id]!.image : null; };
    const stroke = (x: number) => act(() => {
      result.current.brush("start", { x, y: 512 }, "remove", 60);
      result.current.brush("end", { x, y: 512 }, "remove", 60);
    });
    stroke(200);
    stroke(800);
    expect(alpha(maskOf(), 78, 50)).toBe(0);
    act(() => result.current.history.undo());
    expect(alpha(maskOf(), 78, 50)).toBe(255);
    expect(alpha(maskOf(), 19, 50)).toBe(0);
    act(() => result.current.history.undo());
    expect(maskOf()).toBeNull();
  });

  it("reopens overlays and cutouts through resolveAsset, keeping their ids", async () => {
    let doc = createFromSource("1", 100, 100);
    doc = applyMask(doc, doc.objects[0]!.id, "2");
    doc = addMedia(doc, { asset_id: "3", kind: "image", naturalWidth: 40, naturalHeight: 40 });
    const files: Record<string, Blob> = { 1: img(100), 2: img(100), 3: img(40) };
    const { result, onExport } = setup({ sourceAsset: undefined, document: doc, resolveAsset: (id) => files[id] ?? null });
    await ready(result);
    await act(() => result.current.exportNow());
    expect(onExport.mock.calls[0]![0].assets.map((a) => a.id)).toEqual(["1", "2", "3"]);
  });

  it("asks before opening a design with missing parts", async () => {
    const doc = addMedia(createFromSource("1", 100, 100), { asset_id: "3", kind: "image", naturalWidth: 40, naturalHeight: 40 });
    const { result } = setup({ document: doc });
    await waitFor(() => expect(result.current.status.state).toBe("incomplete"));
    act(() => (result.current.status as { skip: () => void }).skip());
    expect(medias(result.current.doc!)).toHaveLength(1);
  });

  it("moves a crop-sized mask from an older save into source space", async () => {
    let doc = createFromSource("1", 200, 100);
    const id = doc.objects[0]!.id;
    doc = updateCrop(applyMask(doc, id, "2"), id, { x: 100, y: 0, width: 50, height: 50 });
    const files: Record<string, Blob> = { 1: img(200, 100), 2: img(50) };
    const { result } = setup({ sourceAsset: undefined, document: doc, resolveAsset: (i) => files[i] ?? null });
    await ready(result);
    const mask = result.current.assets[(findObject(result.current.doc!, id) as MediaObject).mask_asset_id!]!;
    expect([mask.width, mask.height]).toEqual([200, 100]);
  });

  it("shows why a file could not be opened", async () => {
    const { result } = setup({ sourceAsset: new Blob(["bad"]) });
    await waitFor(() => expect(result.current.status).toEqual({ state: "failed", error: "This image couldn't be opened." }));
  });

  it("keeps the work and shows the host's message when saving fails", async () => {
    const dirty = vi.fn();
    const { result } = setup({ onExport: () => Promise.reject(new Error("You're offline")), onDirtyChange: dirty });
    await ready(result);
    act(() => result.current.edit((d) => ({ ...d })));
    await act(() => result.current.exportNow());
    expect(result.current.notice).toBe("You're offline");
    expect(result.current.exporting).toBe(false);
    expect(dirty).toHaveBeenLastCalledWith(true);
  });

  it("rejects broken documents instead of showing the file picker", async () => {
    render(<BlobEditor document={{ version: 99 }} onExport={() => {}} />);
    expect((await screen.findByRole("alert")).textContent).toMatch(/couldn't be read/);
  });
});

describe("print layout", () => {
  const sticker = (id: string) => ({ id, label: id, thumbUrl: `${id}.png` });
  const items = () => document.querySelectorAll(".blob-print-item");

  it("keeps the layout when stickers are added, and loads each sticker once", async () => {
    const resolveAsset = vi.fn(async () => createCanvas(10, 10) as never);
    const props = { onExport: vi.fn() };
    const { rerender } = render(<PrintLayout {...props} assets={[sticker("a")]} resolveAsset={(id) => resolveAsset(...([id] as unknown as []))} />);
    fireEvent.click(screen.getByLabelText("Add a"));
    rerender(<PrintLayout {...props} assets={[sticker("a"), sticker("b")]} resolveAsset={(id) => resolveAsset(...([id] as unknown as []))} />);
    rerender(<PrintLayout {...props} assets={[sticker("a"), sticker("b")]} resolveAsset={(id) => resolveAsset(...([id] as unknown as []))} />);
    await waitFor(() => expect(resolveAsset).toHaveBeenCalledTimes(2));
    expect(items()).toHaveLength(1);
  });

  it("removes with Delete, undoes, and shows the loaded page size", () => {
    const doc = { version: 1, page: { width_mm: 148, height_mm: 210, margin_mm: { top: 10, right: 10, bottom: 10, left: 10 }, background: "#FFFFFF", cut_marks: true }, items: [{ id: "i", asset_id: "a", x_mm: 10, y_mm: 10, width_mm: 40, rotation_deg: 0 }] };
    render(<PrintLayout document={doc} assets={[sticker("a")]} resolveAsset={() => null} onExport={() => {}} />);
    const item = items()[0]!;
    fireEvent.focus(item);
    fireEvent.keyDown(item, { key: "Delete" });
    expect(items()).toHaveLength(0);
    fireEvent.click(screen.getByLabelText("Undo"));
    expect(items()).toHaveLength(1);
    fireEvent.click(screen.getByText("Page"));
    expect(screen.getByText("A5").getAttribute("aria-pressed")).toBe("true");
  });

  it("does not save a sheet with a sticker that could not be loaded", async () => {
    const onExport = vi.fn();
    render(<PrintLayout assets={[sticker("a")]} resolveAsset={() => null} onExport={onExport} />);
    fireEvent.click(screen.getByLabelText("Add a"));
    fireEvent.click(screen.getByText("Export"));
    expect((await screen.findByRole("alert")).textContent).toMatch(/couldn't be loaded/);
    expect(onExport).not.toHaveBeenCalled();
  });
});
