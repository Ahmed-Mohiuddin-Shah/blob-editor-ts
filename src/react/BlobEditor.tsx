import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import "@fontsource/anton/400.css";
import { Eye, ImagePlus, Trash2, TriangleAlert, X } from "lucide-react";
import {
  addText,
  applyMask,
  resolveMaxDurationMs,
  setBackground,
  setMuteSource,
  setOutline,
  setTrim,
  syncDurationFromPrimary,
  updateCropInPlace,
  updateText,
  updateTransform,
  type Background,
  type CompositionDocument,
  type ExportPayload,
  type Point,
} from "../core/index.js";
import { DEFAULT_THEME, accentStyle, resolveThemeMode, usePrefersDark, type ThemeMode } from "./theme.js";
import type { AssetSource, ResolveAsset } from "./assets.js";
import { EditorHeader } from "./EditorHeader.js";
import { EditorStage, STAGE_BLEED, type MaskToolMode } from "./EditorStage.js";
import { ToolNav, type ToolId } from "./ToolNav.js";
import { ToolPanel } from "./ToolPanel.js";
import { PreviewStrip } from "./PreviewStrip.js";
import { Timeline } from "./Timeline.js";
import { TransformInspector } from "./TransformInspector.js";
import { CropInspector } from "./CropInspector.js";
import { CutoutInspector } from "./CutoutInspector.js";
import { TextInspector } from "./TextInspector.js";
import { VideoSettingsInspector } from "./VideoSettingsInspector.js";
import { ColorField } from "./controls.js";
import { useCompositionEditor } from "./useCompositionEditor.js";
import { usePlayback } from "./usePlayback.js";

const TOOL_LABELS: Record<ToolId, string> = {
  transform: "Adjust",
  crop: "Crop",
  cutout: "Cutout",
  text: "Text",
  image: "Add image",
  canvas: "Background",
  video: "Sound",
};

export interface BlobEditorProps {
  sourceAsset?: AssetSource;
  document?: CompositionDocument | unknown;
  /**
   * Returns the file (or URL) behind an id in `document`. Needed to reopen designs that have
   * cutouts or added images; `sourceAsset` only covers the main one.
   */
  resolveAsset?: ResolveAsset;
  /** Runs on every file picked inside the editor, e.g. to compress it to your upload limit. */
  prepareAsset?: (file: Blob) => Blob | Promise<Blob>;
  primary?: string;
  onPrimary?: string;
  secondary?: string;
  onSecondary?: string;
  blocky?: boolean;
  themeMode?: ThemeMode;
  /** Override default 10s gif/video duration cap (ms). */
  maxDurationMs?: number;
  /** `fill` takes the parent's full height and keeps the canvas in view. Default `inline`. */
  layout?: "inline" | "fill";
  title?: ReactNode;
  exportLabel?: string;
  cancelLabel?: string;
  /** May return a promise: the button stays busy, and a rejection's message is shown in the editor. */
  onExport: (payload: ExportPayload) => void | Promise<void>;
  onCancel?: () => void;
  /** True while there are edits that `onExport` has not received. */
  onDirtyChange?: (dirty: boolean) => void;
}

export function BlobEditor({
  primary = DEFAULT_THEME.primary,
  onPrimary = DEFAULT_THEME.onPrimary,
  secondary = DEFAULT_THEME.secondary,
  onSecondary = DEFAULT_THEME.onSecondary,
  blocky = false,
  themeMode = "system",
  layout = "inline",
  ...props
}: BlobEditorProps) {
  const maxMs = resolveMaxDurationMs(props.maxDurationMs);
  const ed = useCompositionEditor({ ...props, maxMs });
  const { doc, history, selected, target } = ed;
  const play = usePlayback(doc, ed.primary, ed.assets);
  const theme = resolveThemeMode(themeMode, usePrefersDark());

  const root = useRef<HTMLDivElement>(null);
  const stageBox = useRef<HTMLDivElement>(null);
  const mediaInput = useRef<HTMLInputElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const [side, setSide] = useState(320);
  const [tool, setTool] = useState<ToolId | null>("transform");
  const [maskMode, setMaskMode] = useState<MaskToolMode>(null);
  const [brushSize, setBrushSize] = useState(28);
  const [points, setPoints] = useState<Point[]>([]);
  const [showPreviews, setShowPreviews] = useState(false);

  const ready = ed.status.state === "ready" && !!doc;
  const isVideo = ed.primary?.kind === "video";
  const videoHasAudio = !isVideo || (ed.primary != null && ed.assets[ed.primary.asset_id]?.hasAudio !== false);
  const available: Record<ToolId, boolean> = {
    transform: !!selected,
    crop: selected?.type === "media",
    cutout: !!target,
    text: true,
    image: !isVideo,
    canvas: !isVideo,
    video: isVideo && videoHasAudio,
  };
  const active = tool && available[tool] ? tool : null;

  useEffect(() => {
    const el = stageBox.current;
    if (!el) return;
    const fit = () => {
      const h = layout === "fill" ? el.clientHeight : Infinity;
      setSide(Math.floor(Math.max(120, Math.min(Math.min(el.clientWidth, h) - 2 * STAGE_BLEED, 880))));
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ready, layout]);

  // Leaving Cutout, or selecting something else, ends any mask tool.
  useEffect(() => {
    if (active !== "cutout") setMaskMode(null);
    setPoints([]);
  }, [active, maskMode, ed.selectedId]);

  function select(id: string | null) {
    ed.setSelectedId(id);
    if (id && id !== ed.selectedId && active !== "crop") {
      setTool(doc?.objects.find((o) => o.id === id)?.type === "text" ? "text" : "transform");
    }
  }

  function onKeyDown(e: KeyboardEvent) {
    const el = e.target as HTMLElement;
    const typing = el.matches("input[type=text], textarea, [contenteditable=true]");
    if (e.key === "Escape" && maskMode) {
      setMaskMode(null);
      return;
    }
    if (typing || !doc) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      if (e.shiftKey) history.redo();
      else history.undo();
    } else if ((e.key === "Delete" || e.key === "Backspace") && ed.canRemove) {
      e.preventDefault();
      ed.remove();
    } else if (selected && !el.matches("input") && e.key.startsWith("Arrow")) {
      e.preventDefault();
      const step = e.shiftKey ? 40 : 4;
      const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
      const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
      ed.edit((d) => updateTransform(d, selected.id, { x: selected.transform.x + dx, y: selected.transform.y + dy }), `nudge:${selected.id}`);
    }
  }

  const removeButton = ed.canRemove && (
    <button type="button" className="blob-btn" onClick={ed.remove}>
      <Trash2 size={18} strokeWidth={1.75} aria-hidden /> Remove {selected?.type === "text" ? "text" : "image"}
    </button>
  );

  const chooseMedia = (
    <button type="button" className="blob-btn blob-btn-primary" onClick={() => mediaInput.current?.click()}>
      Choose media
    </button>
  );
  const back = props.onCancel && (
    <button type="button" className="blob-btn" onClick={props.onCancel}>
      {props.cancelLabel ?? "Back"}
    </button>
  );

  return (
    <div
      ref={root}
      className={`blob-editor is-${theme} is-${layout}${blocky ? " is-blocky" : ""}`}
      style={accentStyle({ primary, onPrimary, secondary, onSecondary }) as CSSProperties}
      data-theme={theme}
      onKeyDown={onKeyDown}
    >
      <input
        ref={mediaInput}
        type="file"
        accept="image/*,video/*,.gif"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) void ed.openMedia(f);
        }}
      />
      <input
        ref={imageInput}
        type="file"
        accept="image/*,.gif"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) void ed.addImage(f).then(() => setTool("transform"));
        }}
      />

      {!ready && (
        <div className="blob-editor-empty" role={ed.status.state === "loading" ? "status" : undefined}>
          {ed.status.state === "loading" && (
            <>
              <div className="blob-skeleton" />
              <p>Opening your media…</p>
            </>
          )}
          {ed.status.state === "empty" && (
            <>
              {ed.status.error ? <p role="alert">{ed.status.error}</p> : <p>Pick an image, GIF or video to start.</p>}
              <div className="blob-actions">
                {chooseMedia}
                {back}
              </div>
            </>
          )}
          {ed.status.state === "failed" && (
            <>
              <p role="alert">{ed.status.error}</p>
              <div className="blob-actions">
                <button type="button" className="blob-btn blob-btn-primary" onClick={ed.retry}>
                  Try again
                </button>
                {back}
              </div>
            </>
          )}
          {ed.status.state === "incomplete" && (
            <>
              <p role="alert">Some added images or cutouts couldn&apos;t be loaded. If you continue without them, saving will remove them.</p>
              <div className="blob-actions">
                <button type="button" className="blob-btn blob-btn-primary" onClick={ed.retry}>
                  Try again
                </button>
                <button type="button" className="blob-btn" onClick={ed.status.skip}>
                  Continue without them
                </button>
                {back}
              </div>
            </>
          )}
        </div>
      )}

      {ready && doc && (
        <>
          <EditorHeader
            onUndo={history.undo}
            onRedo={history.redo}
            canUndo={history.canUndo}
            canRedo={history.canRedo}
            onExport={() => void ed.exportNow()}
            onCancel={props.onCancel}
            cancelLabel={props.cancelLabel}
            exporting={ed.exporting}
            exportLabel={props.exportLabel}
            title={props.title}
            actions={
              <button
                type="button"
                className="blob-icon-btn blob-preview-toggle"
                aria-label="Size previews"
                aria-pressed={showPreviews}
                onClick={() => setShowPreviews((v) => !v)}
              >
                <Eye size={20} strokeWidth={1.75} aria-hidden />
              </button>
            }
          />
          {ed.notice && (
            <div className="blob-notice" role="alert">
              <TriangleAlert size={18} strokeWidth={1.75} aria-hidden />
              <p>{ed.notice}</p>
              <button type="button" className="blob-icon-btn" aria-label="Dismiss" onClick={() => ed.setNotice(null)}>
                <X size={18} strokeWidth={1.75} aria-hidden />
              </button>
            </div>
          )}
          <div className="blob-editor-workspace">
            <div className="blob-editor-stage-col">
              <div className="blob-editor-main" ref={stageBox}>
                <EditorStage
                  doc={doc}
                  assets={ed.assets}
                  maskVersion={ed.maskVersion}
                  selectedId={ed.selectedId}
                  onSelect={select}
                  onTransform={(id, patch) => ed.edit((d) => updateTransform(d, id, patch))}
                  onEditText={(id) => {
                    ed.setSelectedId(id);
                    setTool("text");
                    requestAnimationFrame(() => root.current?.querySelector<HTMLInputElement>(".blob-text-input")?.select());
                  }}
                  side={side}
                  cornerRadius={blocky ? 0 : 24}
                  playheadMs={Math.max(0, Math.min(play.playheadMs, doc.duration_ms - 1))}
                  playing={play.playing}
                  maskMode={maskMode}
                  brushSize={brushSize}
                  onBrush={(phase, p) => ed.brush(phase, p, maskMode, brushSize)}
                  polygonPoints={points}
                  onPolygonPoint={(p) => setPoints((all) => [...all, p])}
                  cropId={active === "crop" ? ed.selectedId : null}
                  onCrop={(id, crop) => ed.edit((d) => updateCropInPlace(d, id, crop), `crop:${id}`)}
                  onCommit={history.commit}
                />
              </div>
              <Timeline
                doc={doc}
                playheadMs={play.playheadMs}
                onSeek={play.seek}
                playing={play.playing}
                onTogglePlay={play.toggle}
                onTrimPrimary={(from, to) => {
                  if (!ed.primary) return;
                  const { id } = ed.primary;
                  ed.edit((d) => syncDurationFromPrimary(setTrim(d, id, from, to), maxMs));
                  play.seek(0);
                }}
                onResetTrim={() => {
                  if (!ed.primary) return;
                  const { id, asset_id } = ed.primary;
                  const full = Math.min(maxMs, ed.assets[asset_id]?.durationMs || doc.duration_ms);
                  ed.edit((d) => syncDurationFromPrimary(setTrim(d, id, 0, full), maxMs));
                }}
              />
            </div>

            <div className={`blob-editor-rail${showPreviews ? " is-open" : ""}`}>
              <PreviewStrip urls={ed.previews} />
            </div>

            <div className="blob-editor-tools">
              <ToolPanel toolId={active} title={active ? TOOL_LABELS[active] : ""} onClose={() => setTool(null)}>
                {active === "transform" && selected && (
                  <>
                    <TransformInspector
                      obj={selected}
                      onChange={(patch) => ed.edit((d) => updateTransform(d, selected.id, patch), `adjust:${selected.id}`)}
                      onCommit={history.commit}
                    />
                    {removeButton}
                  </>
                )}
                {active === "crop" && selected?.type === "media" && ed.assets[selected.asset_id] && (
                  <CropInspector
                    obj={selected}
                    naturalW={ed.assets[selected.asset_id]!.width}
                    naturalH={ed.assets[selected.asset_id]!.height}
                    onChange={(crop) => ed.edit((d) => updateCropInPlace(d, selected.id, crop), `crop:${selected.id}`)}
                    onCommit={history.commit}
                  />
                )}
                {active === "cutout" && target && (
                  <CutoutInspector
                    obj={target}
                    maskMode={maskMode}
                    brushSize={brushSize}
                    polygonPoints={points.length}
                    onBrushSize={setBrushSize}
                    onOutline={(o) => ed.edit((d) => setOutline(d, target.id, o), `outline:${target.id}`)}
                    onMaskMode={setMaskMode}
                    onClearMask={() => ed.edit((d) => applyMask(d, target.id, null))}
                    onApplyPolygon={() => {
                      ed.cutPolygon(points);
                      setMaskMode(null);
                    }}
                    onCommit={history.commit}
                  />
                )}
                {active === "text" && (
                  <>
                    <button
                      type="button"
                      className="blob-btn"
                      onClick={() => {
                        const next = addText(doc);
                        history.update(next);
                        ed.setSelectedId(next.objects[next.objects.length - 1]!.id);
                      }}
                    >
                      Add text
                    </button>
                    {selected?.type === "text" && (
                      <>
                        <TextInspector
                          key={selected.id}
                          obj={selected}
                          onChange={(patch) =>
                            ed.edit((d) => updateText(d, selected.id, patch), `text:${selected.id}:${Object.keys(patch.style ?? patch).join()}`)
                          }
                          onCommit={history.commit}
                        />
                        {removeButton}
                      </>
                    )}
                  </>
                )}
                {active === "image" && (
                  <>
                    <p className="blob-hint">Place another image or GIF on top.</p>
                    <button type="button" className="blob-btn" onClick={() => imageInput.current?.click()}>
                      <ImagePlus size={18} strokeWidth={1.75} aria-hidden /> Choose image
                    </button>
                  </>
                )}
                {active === "canvas" && (
                  <div className="blob-actions">
                    <ColorField
                      label="Colour"
                      value={doc.canvas.background}
                      fallback="#ffffff"
                      onChange={(hex) => ed.edit((d) => setBackground(d, hex as Background), "background")}
                      onCommit={history.commit}
                    />
                    <button
                      type="button"
                      className="blob-btn"
                      disabled={doc.canvas.background === "transparent"}
                      onClick={() => ed.edit((d) => setBackground(d, "transparent"))}
                    >
                      Make transparent
                    </button>
                  </div>
                )}
                {active === "video" && (
                  <VideoSettingsInspector doc={doc} onMuteChange={(m) => ed.edit((d) => setMuteSource(d, m))} onCommit={history.commit} />
                )}
              </ToolPanel>
              <ToolNav
                tools={(Object.keys(TOOL_LABELS) as ToolId[]).map((id) => ({ id, label: TOOL_LABELS[id], available: available[id] }))}
                active={active}
                onSelect={(id) => setTool((cur) => (cur === id ? null : id))}
              />
            </div>
          </div>
        </>
      )}
    </div>
  );
}

export default BlobEditor;
