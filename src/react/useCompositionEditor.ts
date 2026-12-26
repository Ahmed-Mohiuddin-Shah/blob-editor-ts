/** Everything the composition editor knows and can do, without any markup. */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  addMedia,
  applyMask,
  canvasToSource,
  cloneMask,
  collectAssetIds,
  createFromSource,
  drawMaskPolygon,
  findObject,
  newObjectId,
  paintMaskSegment,
  removeObject,
  renderExports,
  renderMaskBlob,
  setMuteSource,
  validateDocument,
  type CompositionDocument,
  type ExportPayload,
  type MediaObject,
  type Point,
} from "../core/index.js";
import {
  disposeAll,
  exportAssets,
  loadAsset,
  loadDocumentAssets,
  maskAsset,
  MediaLoadError,
  upgradeMasks,
  withoutAssets,
  type AssetMap,
  type AssetSource,
  type ResolveAsset,
} from "./assets.js";
import type { MaskToolMode } from "./EditorStage.js";
import { fontReady } from "./fontReady.js";
import { useHistory } from "./useHistory.js";

export type EditorStatus =
  | { state: "empty"; error?: string }
  | { state: "loading" }
  | { state: "failed"; error: string }
  /** Some saved parts could not be loaded; the user decides whether to go on without them. */
  | { state: "incomplete"; skip: () => void }
  | { state: "ready" };

export interface CompositionEditorOptions {
  sourceAsset?: AssetSource;
  document?: unknown;
  resolveAsset?: ResolveAsset;
  prepareAsset?: (file: Blob) => Blob | Promise<Blob>;
  maxMs: number;
  onExport: (payload: ExportPayload) => void | Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
}

const messageOf = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

export function useCompositionEditor(opts: CompositionEditorOptions) {
  const { maxMs } = opts;
  const history = useHistory<CompositionDocument>();
  const [assets, setAssets] = useState<AssetMap>({});
  const assetsRef = useRef<AssetMap>({});
  const [maskVersion, setMaskVersion] = useState(0);
  const [status, setStatus] = useState<EditorStatus>({ state: opts.sourceAsset || opts.document ? "loading" : "empty" });
  const [attempt, setAttempt] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [saved, setSaved] = useState<CompositionDocument | null>(null);
  /** Changes whenever new media is opened, so late results of an older load are dropped. */
  const session = useRef(0);
  const latest = useRef(opts);
  latest.current = opts;

  const putAssets = useCallback((next: AssetMap) => {
    assetsRef.current = next;
    setAssets(next);
  }, []);

  const start = useCallback(
    (doc: CompositionDocument, loaded: AssetMap) => {
      const primary = doc.objects.find((o): o is MediaObject => o.type === "media");
      if (primary?.kind === "video" && loaded[primary.asset_id]?.hasAudio === false) {
        doc = setMuteSource(doc, true);
      }
      disposeAll(assetsRef.current);
      putAssets(loaded);
      history.reset(doc);
      setSaved(doc);
      setSelectedId(doc.objects.find((o) => o.type === "media")?.id ?? null);
      setNotice(null);
      setStatus({ state: "ready" });
    },
    [history, putAssets],
  );

  const openMedia = useCallback(
    async (source: AssetSource, onError: "empty" | "failed" = "empty") => {
      const mine = ++session.current;
      setStatus({ state: "loading" });
      try {
        const picked = onError === "empty" && typeof source !== "string";
        const prepared = picked ? await latest.current.prepareAsset?.(source) : undefined;
        const asset = await loadAsset(prepared ?? source, maxMs);
        if (mine !== session.current) return asset.dispose();
        const id = newObjectId("local");
        const delays = asset.gif?.delaysMs;
        const doc = createFromSource(id, asset.width, asset.height, "transparent", {
          kind: asset.kind,
          durationMs: asset.durationMs,
          maxDurationMs: maxMs,
          fps: delays?.length
            ? Math.max(1, Math.round((1000 * delays.length) / delays.reduce((a, b) => a + b, 0)))
            : undefined,
        });
        start(doc, { [id]: asset });
      } catch (e) {
        if (mine !== session.current) return;
        const error = messageOf(e, "This file couldn't be opened.");
        setStatus(onError === "empty" ? { state: "empty", error } : { state: "failed", error });
      }
    },
    [maxMs, start],
  );

  // Open what the host passed in. Runs twice under StrictMode; the session counter drops the first.
  useEffect(() => {
    const { document: raw, sourceAsset, resolveAsset } = latest.current;
    if (raw) {
      const mine = ++session.current;
      setStatus({ state: "loading" });
      void (async () => {
        let doc: CompositionDocument;
        try {
          doc = validateDocument(raw, { maxDurationMs: maxMs });
        } catch {
          if (mine === session.current) setStatus({ state: "failed", error: "This sticker's saved design couldn't be read." });
          return;
        }
        const { assets: loaded, missing } = await loadDocumentAssets(doc, sourceAsset, resolveAsset, maxMs);
        if (mine !== session.current) return disposeAll(loaded);
        const primary = doc.objects.find((o): o is MediaObject => o.type === "media");
        if (primary && missing.includes(primary.asset_id)) {
          disposeAll(loaded);
          setStatus({ state: "failed", error: "The original file for this sticker couldn't be loaded." });
        } else if (missing.length) {
          setStatus({
            state: "incomplete",
            skip: () => {
              const rest = withoutAssets(doc, missing);
              start(upgradeMasks(rest, loaded), loaded);
            },
          });
        } else {
          start(upgradeMasks(doc, loaded), loaded);
        }
      })();
    } else if (sourceAsset) {
      void openMedia(sourceAsset, "failed");
    }
    const counter = session;
    return () => {
      counter.current++;
    };
    // Only on mount and on "Try again": later prop changes must not throw away edits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);

  // Not in the effect above: StrictMode would revoke files that are still in use.
  useEffect(() => () => disposeAll(assetsRef.current), []);

  const doc = history.present;
  const dirty = doc != null && doc !== saved;
  useEffect(() => {
    latest.current.onDirtyChange?.(dirty);
  }, [dirty]);

  // Undo can only reach the last few masks; let the rest be collected.
  useEffect(() => {
    if (!doc) return;
    const used = new Set(history.reachable().flatMap(collectAssetIds));
    const unused = Object.keys(assetsRef.current).filter((id) => !used.has(id));
    if (!unused.length) return;
    const next = { ...assetsRef.current };
    for (const id of unused) {
      next[id]!.dispose();
      delete next[id];
    }
    putAssets(next);
  }, [doc, history, putAssets]);

  const edit = useCallback(
    (fn: (d: CompositionDocument) => CompositionDocument, gesture?: string) => {
      const d = history.current();
      if (d) history.update(fn(d), gesture);
    },
    [history],
  );

  const selected = doc && selectedId ? findObject(doc, selectedId) : undefined;
  const primary = doc?.objects.find((o): o is MediaObject => o.type === "media");
  const canRemove = !!selected && selected.id !== primary?.id;

  const remove = useCallback(() => {
    if (!canRemove || !selectedId) return;
    edit((d) => removeObject(d, selectedId));
    setSelectedId(null);
  }, [canRemove, edit, selectedId]);

  const addImage = useCallback(
    async (file: Blob) => {
      const mine = session.current;
      setNotice(null);
      try {
        const asset = await loadAsset((await latest.current.prepareAsset?.(file)) ?? file, maxMs);
        if (mine !== session.current) return asset.dispose();
        if (asset.kind === "video") {
          asset.dispose();
          throw new MediaLoadError("Videos can't be added on top of a sticker. Pick an image or GIF.");
        }
        const id = newObjectId("ov");
        const objectId = newObjectId("media");
        putAssets({ ...assetsRef.current, [id]: asset });
        edit((d) =>
          addMedia(d, { id: objectId, asset_id: id, kind: asset.kind, naturalWidth: asset.width, naturalHeight: asset.height }),
        );
        setSelectedId(objectId);
      } catch (e) {
        if (mine === session.current) setNotice(messageOf(e, "This image couldn't be added."));
      }
    },
    [edit, maxMs, putAssets],
  );

  // ---- cutout ----
  const stroke = useRef<{ canvas: HTMLCanvasElement; media: MediaObject; last: Point } | null>(null);
  const target = selected?.type === "media" && selected.kind === "image" ? selected : null;

  const brush = useCallback(
    (phase: "start" | "move" | "end", p: Point, mode: MaskToolMode, size: number) => {
      if (phase === "end") {
        stroke.current = null;
        history.commit();
        return;
      }
      const media = phase === "start" ? target : stroke.current?.media;
      const src = media && assetsRef.current[media.asset_id];
      if (!media || !src || (mode !== "add" && mode !== "remove")) return;
      const natural = { w: src.width, h: src.height };
      const at = canvasToSource(media, natural, p);
      if (phase === "start") {
        // A new mask per stroke, so undo goes back to the pixels before it.
        const prev = media.mask_asset_id ? (assetsRef.current[media.mask_asset_id]?.image ?? null) : null;
        const mask = maskAsset(cloneMask(prev, natural));
        const id = newObjectId("mask");
        stroke.current = { canvas: mask.image as HTMLCanvasElement, media, last: at };
        putAssets({ ...assetsRef.current, [id]: mask });
        edit((d) => applyMask(d, media.id, id));
      }
      const s = stroke.current;
      if (!s) return;
      const radius = size / Math.max(Math.abs(media.transform.scale_x), 0.01);
      paintMaskSegment(s.canvas, natural, phase === "start" ? [at] : [s.last, at], radius, mode);
      s.last = at;
      setMaskVersion((v) => v + 1);
    },
    [edit, history, putAssets, target],
  );

  const cutPolygon = useCallback(
    (points: Point[]) => {
      const src = target && assetsRef.current[target.asset_id];
      if (!target || !src || points.length < 3) return;
      const natural = { w: src.width, h: src.height };
      const prev = target.mask_asset_id ? (assetsRef.current[target.mask_asset_id]?.image ?? null) : null;
      const id = newObjectId("mask");
      const mask = maskAsset(drawMaskPolygon(prev, natural, points.map((p) => canvasToSource(target, natural, p))));
      putAssets({ ...assetsRef.current, [id]: mask });
      edit((d) => applyMask(d, target.id, id));
    },
    [edit, putAssets, target],
  );

  // ---- output ----
  const resolver = useCallback((id: string) => {
    const a = assetsRef.current[id];
    return a ? (a.renderVideo ?? a.image) : null;
  }, []);

  /** Renders share one video element, so they run one after another. */
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const render = useCallback(
    (d: CompositionDocument) => {
      const run = queue.current.then(fontReady).then(() => renderExports(d, resolver));
      queue.current = run.catch(() => {});
      return run;
    },
    [resolver],
  );

  const [previews, setPreviews] = useState<{ chat?: string; thumbnail?: string; full?: string }>({});
  useEffect(() => {
    if (!doc) return;
    let stale = false;
    const timer = setTimeout(() => {
      render(doc)
        .then((ex) => {
          if (stale) return;
          setPreviews({
            chat: URL.createObjectURL(ex.chat),
            thumbnail: URL.createObjectURL(ex.thumbnail),
            full: URL.createObjectURL(ex.full),
          });
        })
        .catch(() => {
          /* The stage still shows the work, and export reports its own errors. */
        });
    }, 250);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [doc, maskVersion, render]);
  useEffect(
    () => () => {
      for (const u of Object.values(previews)) if (u) URL.revokeObjectURL(u);
    },
    [previews],
  );

  const busy = useRef(false);
  const exportNow = useCallback(async () => {
    const d = history.current();
    if (!d || busy.current) return;
    busy.current = true;
    history.commit();
    setExporting(true);
    setNotice(null);
    try {
      const exports = await render(d);
      await latest.current.onExport({
        document: d,
        assets: await exportAssets(d, assetsRef.current),
        exports,
        mask: (await renderMaskBlob(d, resolver)) ?? undefined,
        meta: {
          background: d.canvas.background,
          width: 1024,
          height: 1024,
          mimeType: "image/png",
          duration_ms: d.duration_ms,
          has_audio: d.audio?.mute_source === false,
        },
      });
      setSaved(d);
    } catch (e) {
      setNotice(messageOf(e, "Something went wrong while saving. Your work is still here, so try again."));
    } finally {
      busy.current = false;
      setExporting(false);
    }
  }, [history, render, resolver]);

  return useMemo(
    () => ({
      doc, assets, maskVersion, status, history, edit, selected, selectedId, setSelectedId, primary, target,
      canRemove, remove, addImage, brush, cutPolygon, previews, exporting, exportNow, notice, setNotice, openMedia,
      retry: () => setAttempt((n) => n + 1),
    }),
    [
      doc, assets, maskVersion, status, history, edit, selected, selectedId, primary, target, canRemove, remove,
      addImage, brush, cutPolygon, previews, exporting, exportNow, notice, openMedia,
    ],
  );
}
