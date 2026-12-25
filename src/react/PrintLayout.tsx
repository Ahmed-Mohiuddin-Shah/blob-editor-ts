import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent, PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { File as FileIcon, Grid3x3, Move, Sticker, Trash2, TriangleAlert, X } from "lucide-react";
import {
  addPrintItem,
  createEmptyPrintDocument,
  layoutGrid,
  movePrintItem,
  pageA4,
  pageA5,
  pageCustom,
  removePrintItem,
  renderPrintPngBlob,
  resizePrintItem,
  rotatePrintItem,
  setPrintPage,
  validatePrintDocument,
  type PrintAssetMeta,
  type PrintDocument,
  type PrintExportPayload,
  type PrintPage,
} from "../core/print/index.js";
import { DEFAULT_THEME, accentStyle, resolveThemeMode, usePrefersDark, type ThemeMode } from "./theme.js";
import { EditorHeader } from "./EditorHeader.js";
import { ToolNav } from "./ToolNav.js";
import { ToolPanel } from "./ToolPanel.js";
import { CheckField, RangeField } from "./controls.js";
import { useHistory } from "./useHistory.js";

export interface PrintLayoutProps {
  document?: PrintDocument | unknown;
  /** Sticker tray entries (ids must match resolveAsset). Add to it at any time; the layout is kept. */
  assets: PrintAssetMeta[];
  resolveAsset: (assetId: string) => Promise<CanvasImageSource | null> | CanvasImageSource | null;
  primary?: string;
  onPrimary?: string;
  secondary?: string;
  onSecondary?: string;
  blocky?: boolean;
  themeMode?: ThemeMode;
  title?: ReactNode;
  exportLabel?: string;
  cancelLabel?: string;
  /** Extra controls at the top of the Stickers panel, e.g. an "Add stickers" button. */
  trayActions?: ReactNode;
  /** May return a promise: the button stays busy, and a rejection's message is shown in the editor. */
  onExport: (payload: PrintExportPayload) => void | Promise<void>;
  onCancel?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}

type Section = "stickers" | "layout" | "transform" | "page";
const SECTIONS = [
  { id: "stickers", label: "Stickers", icon: Sticker },
  { id: "layout", label: "Grid", icon: Grid3x3 },
  { id: "transform", label: "Adjust", icon: Move },
  { id: "page", label: "Page", icon: FileIcon },
] as const;

const PAGES = [
  { id: "a4", label: "A4", make: pageA4 },
  { id: "a5", label: "A5", make: pageA5 },
  { id: "square", label: "Square", make: () => pageCustom(210, 210) },
] as const;

const MIN_MM = 8;

type Drag =
  | { kind: "move"; id: string; ox: number; oy: number; startX: number; startY: number }
  | { kind: "resize"; id: string; startW: number; startX: number };

type Loaded = { image: CanvasImageSource; thumb?: string; aspect: number };

const sameSize = (a: PrintPage, b: PrintPage) =>
  Math.abs(a.width_mm - b.width_mm) < 0.5 && Math.abs(a.height_mm - b.height_mm) < 0.5;

function describe(image: CanvasImageSource, needThumb: boolean): Loaded {
  const i = image as { naturalWidth?: number; naturalHeight?: number; width: number; height: number };
  const w = i.naturalWidth || i.width || 1;
  const h = i.naturalHeight || i.height || 1;
  let thumb: string | undefined;
  if (needThumb) {
    const k = Math.min(1, 256 / Math.max(w, h));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(w * k));
    c.height = Math.max(1, Math.round(h * k));
    c.getContext("2d")!.drawImage(image, 0, 0, c.width, c.height);
    thumb = c.toDataURL("image/png");
  }
  return { image, thumb, aspect: w / h };
}

function initialDocument(raw: unknown): { doc: PrintDocument; broken: boolean } {
  const empty = createEmptyPrintDocument(pageA4());
  if (!raw) return { doc: empty, broken: false };
  try {
    return { doc: validatePrintDocument(raw), broken: false };
  } catch {
    return { doc: empty, broken: true };
  }
}

export function PrintLayout({
  primary = DEFAULT_THEME.primary,
  onPrimary = DEFAULT_THEME.onPrimary,
  secondary = DEFAULT_THEME.secondary,
  onSecondary = DEFAULT_THEME.onSecondary,
  blocky = false,
  themeMode = "system",
  ...props
}: PrintLayoutProps) {
  const { assets } = props;
  const theme = resolveThemeMode(themeMode, usePrefersDark());
  const [first] = useState(() => initialDocument(props.document));
  const history = useHistory<PrintDocument>(first.doc);
  const doc = history.present!;
  const [saved, setSaved] = useState(first.doc);
  const [notice, setNotice] = useState<string | null>(
    first.broken ? "The saved layout couldn't be read, so this is an empty page." : null,
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [section, setSection] = useState<Section | null>("stickers");
  const [loaded, setLoaded] = useState<Record<string, Loaded>>({});
  const [brokenThumbs, setBrokenThumbs] = useState<Record<string, true>>({});
  const [busy, setBusy] = useState(false);
  const [rows, setRows] = useState(3);
  const [cols, setCols] = useState(3);
  const stageRef = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const latest = useRef(props);
  latest.current = props;

  // Hosts often pass a new array and callback on every render, so go by id and load each one once.
  const started = useRef(new Map<string, Promise<void>>());
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const load = useCallback((id: string, needThumb: boolean) => {
    const running = started.current.get(id);
    if (running) return running;
    const p = (async () => {
      try {
        const image = await latest.current.resolveAsset(id);
        if (!image) throw new Error("missing");
        const entry = describe(image, needThumb);
        if (alive.current) setLoaded((l) => ({ ...l, [id]: entry }));
      } catch {
        started.current.delete(id); // retried on export
      }
    })();
    started.current.set(id, p);
    return p;
  }, []);
  const ids = assets.map((a) => a.id).join("\n");
  useEffect(() => {
    for (const a of latest.current.assets) void load(a.id, !a.thumbUrl);
  }, [ids, load]);

  const dirty = doc !== saved;
  useEffect(() => {
    latest.current.onDirtyChange?.(dirty);
  }, [dirty]);

  const edit = (fn: (d: PrintDocument) => PrintDocument, gesture?: string) => {
    const d = history.current();
    if (d) history.update(fn(d), gesture);
  };
  const selected = doc.items.find((i) => i.id === selectedId);
  const aspectOf = (assetId: string) => loaded[assetId]?.aspect ?? 1;
  const thumbOf = (assetId: string) =>
    brokenThumbs[assetId] ? undefined : (assets.find((a) => a.id === assetId)?.thumbUrl ?? loaded[assetId]?.thumb);
  const thumbFailed = (assetId: string) => setBrokenThumbs((b) => ({ ...b, [assetId]: true }));
  const labelOf = (assetId: string) => assets.find((a) => a.id === assetId)?.label ?? "Sticker";
  const maxWidth = Math.min(doc.page.width_mm, doc.page.height_mm);

  function add(assetId: string) {
    const before = doc.items.length;
    // Step each new sticker so it does not land exactly on the last one.
    const off = (before % 8) * 6;
    const m = doc.page.margin_mm;
    edit((d) => addPrintItem(d, { asset_id: assetId, width_mm: 40, x_mm: m.left + off, y_mm: m.top + off }));
    setSelectedId(history.current()!.items[before]!.id);
  }

  function remove() {
    if (!selected) return;
    edit((d) => removePrintItem(d, selected.id));
    setSelectedId(null);
  }

  function begin(e: ReactPointerEvent, id: string, kind: Drag["kind"]) {
    e.stopPropagation();
    const it = doc.items.find((i) => i.id === id);
    if (!it) return;
    setSelectedId(id);
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current =
      kind === "move"
        ? { kind, id, ox: it.x_mm, oy: it.y_mm, startX: e.clientX, startY: e.clientY }
        : { kind, id, startW: it.width_mm, startX: e.clientX };
  }

  function onPointerMove(e: ReactPointerEvent) {
    const d = drag.current;
    if (!d) return;
    const mm = doc.page.width_mm / Math.max(1, stageRef.current?.clientWidth ?? 300);
    if (d.kind === "move") {
      const x = d.ox + (e.clientX - d.startX) * mm;
      const y = d.oy + (e.clientY - d.startY) * mm;
      edit((p) => movePrintItem(p, d.id, x, y), `move:${d.id}`);
    } else {
      const w = Math.min(maxWidth, Math.max(MIN_MM, d.startW + (e.clientX - d.startX) * mm));
      edit((p) => resizePrintItem(p, d.id, w), `resize:${d.id}`);
    }
  }

  function endDrag() {
    if (!drag.current) return;
    drag.current = null;
    history.commit();
  }

  function onKeyDown(e: KeyboardEvent) {
    const el = e.target as HTMLElement;
    if (el.matches("input[type=text], input[type=number], input:not([type]), textarea")) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      if (e.shiftKey) history.redo();
      else history.undo();
    } else if ((e.key === "Delete" || e.key === "Backspace") && selected) {
      e.preventDefault();
      remove();
    } else if (selected && !el.matches("input") && e.key.startsWith("Arrow")) {
      e.preventDefault();
      const step = e.shiftKey ? 10 : 1;
      const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
      const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
      edit((d) => movePrintItem(d, selected.id, selected.x_mm + dx, selected.y_mm + dy), `nudge:${selected.id}`);
    }
  }

  async function doExport() {
    if (busy) return;
    history.commit();
    setBusy(true);
    setNotice(null);
    try {
      const needed = [...new Set(doc.items.map((i) => i.asset_id))];
      const images = new Map<string, CanvasImageSource>();
      for (const id of needed) {
        const image = loaded[id]?.image ?? (await latest.current.resolveAsset(id));
        if (!image) throw new Error(`"${labelOf(id)}" couldn't be loaded. Try again, or remove it from the page.`);
        images.set(id, image);
      }
      const previewPng = await renderPrintPngBlob(doc, (id) => images.get(id) ?? null, 96);
      await latest.current.onExport({ document: doc, previewPng });
      setSaved(doc);
    } catch (e) {
      setNotice(e instanceof Error && e.message ? e.message : "Something went wrong while saving. Your layout is still here, so try again.");
    } finally {
      setBusy(false);
    }
  }

  const checker = "repeating-conic-gradient(var(--blob-checker-a) 0% 25%, var(--blob-checker-b) 0% 50%) 50% / 16px 16px";
  const aspect = doc.page.width_mm / doc.page.height_mm;
  const active = SECTIONS.find((s) => s.id === section);

  return (
    <div
      className={`blob-editor blob-print-layout is-fill is-${theme}${blocky ? " is-blocky" : ""}`}
      style={accentStyle({ primary, onPrimary, secondary, onSecondary }) as CSSProperties}
      data-theme={theme}
      onKeyDown={onKeyDown}
    >
      <EditorHeader
        onUndo={history.undo}
        onRedo={history.redo}
        canUndo={history.canUndo}
        canRedo={history.canRedo}
        onExport={() => void doExport()}
        onCancel={props.onCancel}
        cancelLabel={props.cancelLabel}
        exporting={busy}
        exportLabel={props.exportLabel}
        exportDisabled={!doc.items.length}
        title={props.title}
      />
      {notice && (
        <div className="blob-notice" role="alert">
          <TriangleAlert size={18} strokeWidth={1.75} aria-hidden />
          <p>{notice}</p>
          <button type="button" className="blob-icon-btn" aria-label="Dismiss" onClick={() => setNotice(null)}>
            <X size={18} strokeWidth={1.75} aria-hidden />
          </button>
        </div>
      )}
      <div className="blob-editor-workspace">
        <div className="blob-editor-stage-col">
          <div
            className="blob-print-stage-wrap"
            onPointerDown={() => setSelectedId(null)}
            onPointerMove={onPointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
          >
            <div
              ref={stageRef}
              className="blob-print-stage"
              style={
                {
                  "--print-aspect": String(aspect),
                  background: doc.page.background === "transparent" ? checker : doc.page.background,
                } as CSSProperties
              }
            >
              {doc.items.map((it) => {
                const thumb = thumbOf(it.asset_id);
                const isSelected = it.id === selectedId;
                return (
                  <div
                    key={it.id}
                    role="button"
                    tabIndex={0}
                    aria-label={labelOf(it.asset_id)}
                    aria-pressed={isSelected}
                    className={`blob-print-item${isSelected ? " is-selected" : ""}`}
                    style={{
                      left: `${(it.x_mm / doc.page.width_mm) * 100}%`,
                      top: `${(it.y_mm / doc.page.height_mm) * 100}%`,
                      width: `${(it.width_mm / doc.page.width_mm) * 100}%`,
                      aspectRatio: String(aspectOf(it.asset_id)),
                      transform: `rotate(${it.rotation_deg}deg)`,
                    }}
                    onPointerDown={(e) => begin(e, it.id, "move")}
                    onFocus={() => setSelectedId(it.id)}
                  >
                    {thumb ? (
                      <img src={thumb} alt="" draggable={false} onError={() => thumbFailed(it.asset_id)} />
                    ) : (
                      <span className="blob-print-missing">{labelOf(it.asset_id)}</span>
                    )}
                    {isSelected && <span className="blob-print-resize" onPointerDown={(e) => begin(e, it.id, "resize")} />}
                  </div>
                );
              })}
              {doc.page.cut_marks && <CutMarks page={doc.page} />}
              {!doc.items.length && <p className="blob-print-empty">Pick a sticker to place it here, or use Grid to fill the page.</p>}
            </div>
          </div>
        </div>

        <div className="blob-editor-tools">
          <ToolPanel toolId={section} title={active?.label ?? ""} onClose={() => setSection(null)}>
            {section === "stickers" && (
              <>
                {props.trayActions}
                <div className="blob-print-tray">
                  {assets.map((a) => (
                    <button key={a.id} type="button" className="blob-print-tray-item" aria-label={`Add ${a.label ?? "sticker"}`} title={a.label} onClick={() => add(a.id)}>
                      {thumbOf(a.id) ? <img src={thumbOf(a.id)} alt="" onError={() => thumbFailed(a.id)} /> : <span>{a.label ?? "…"}</span>}
                    </button>
                  ))}
                </div>
                {!assets.length && <p className="blob-hint">No stickers yet.</p>}
              </>
            )}
            {section === "layout" && (
              <>
                <RangeField label="Rows" min={1} max={8} value={rows} onChange={setRows} />
                <RangeField label="Columns" min={1} max={8} value={cols} onChange={setCols} />
                {assets.length > rows * cols && (
                  <p className="blob-hint">
                    {rows * cols} of your {assets.length} stickers fit in this grid.
                  </p>
                )}
                <button
                  type="button"
                  className="blob-btn"
                  disabled={!assets.length}
                  onClick={() => {
                    edit((d) => layoutGrid(assets.map((a) => a.id), d.page, { rows, columns: cols, gap_mm: 2 }));
                    setSelectedId(null);
                  }}
                >
                  {doc.items.length ? "Replace with grid" : "Fill page"}
                </button>
              </>
            )}
            {section === "transform" &&
              (selected ? (
                <>
                  <RangeField
                    label="Width"
                    display={`${Math.round(selected.width_mm)} mm`}
                    min={MIN_MM}
                    max={maxWidth}
                    value={selected.width_mm}
                    onChange={(v) => edit((d) => resizePrintItem(d, selected.id, v), `width:${selected.id}`)}
                    onCommit={history.commit}
                  />
                  <RangeField
                    label="Rotation"
                    display={`${Math.round(selected.rotation_deg)}°`}
                    min={-180}
                    max={180}
                    value={selected.rotation_deg}
                    onChange={(v) => edit((d) => rotatePrintItem(d, selected.id, v), `rotate:${selected.id}`)}
                    onCommit={history.commit}
                  />
                  <button type="button" className="blob-btn" onClick={remove}>
                    <Trash2 size={18} strokeWidth={1.75} aria-hidden /> Remove sticker
                  </button>
                </>
              ) : (
                <p className="blob-hint">Select a sticker on the page to change it.</p>
              ))}
            {section === "page" && (
              <>
                <div className="blob-segmented" role="group" aria-label="Page size">
                  {PAGES.map((p) => {
                    const page = p.make();
                    return (
                      <button
                        key={p.id}
                        type="button"
                        aria-pressed={sameSize(page, doc.page)}
                        onClick={() =>
                          edit((d) => setPrintPage(d, { ...page, cut_marks: d.page.cut_marks, background: d.page.background }))
                        }
                      >
                        {p.label}
                      </button>
                    );
                  })}
                </div>
                <CheckField checked={doc.page.cut_marks} onChange={(on) => edit((d) => setPrintPage(d, { ...d.page, cut_marks: on }))}>
                  Cut marks
                </CheckField>
                <CheckField
                  checked={doc.page.background !== "transparent"}
                  onChange={(on) => edit((d) => setPrintPage(d, { ...d.page, background: on ? "#FFFFFF" : "transparent" }))}
                >
                  White background
                </CheckField>
              </>
            )}
          </ToolPanel>
          <ToolNav
            label="Print tools"
            tools={SECTIONS.map((s) => ({ ...s, available: true }))}
            active={section}
            onSelect={(id) => setSection((cur) => (cur === id ? null : id))}
          />
        </div>
      </div>
    </div>
  );
}

/** Same marks as `renderPrintPage`: 3 mm crosses at the margin corners. */
function CutMarks({ page }: { page: PrintPage }) {
  const m = page.margin_mm;
  const xs = [m.left, page.width_mm - m.right];
  const ys = [m.top, page.height_mm - m.bottom];
  const d = xs.flatMap((x) => ys.map((y) => `M${x - 3} ${y}h6M${x} ${y - 3}v6`)).join("");
  return (
    <svg className="blob-print-cutmarks" viewBox={`0 0 ${page.width_mm} ${page.height_mm}`} aria-hidden>
      <path d={d} stroke="#000" strokeWidth={0.2} fill="none" />
    </svg>
  );
}
