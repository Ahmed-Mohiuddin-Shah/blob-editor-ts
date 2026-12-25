import { useEffect, useRef, useState } from "react";
import { Circle, Group, Image as KonvaImage, Layer, Line, Rect, Shape, Stage, Transformer } from "react-konva";
import type Konva from "konva";
import {
  CANVAS_SIZE,
  canvasToSource,
  composeMediaLayer,
  drawTextContent,
  gifFrameAt,
  mapCompToSource,
  textFont,
  type CompositionDocument,
  type CropRect,
  type MediaObject,
  type Point,
  type TextObject,
  type Transform,
} from "../core/index.js";
import { fontReady } from "./fontReady.js";
import { toHtmlCanvas, type AssetMap } from "./assets.js";

export type MaskToolMode = "add" | "remove" | "polygon" | null;

const ACCENT = "#f10ea0";
/** Room around the canvas, in screen pixels, so handles on its edge are not cut off. */
export const STAGE_BLEED = 10;
/** Canvas units. Handles stay this size on screen whatever the object's own scale. */
const HANDLE = 44;

export interface EditorStageProps {
  doc: CompositionDocument;
  assets: AssetMap;
  /** Bumped when a mask canvas is painted in place. */
  maskVersion: number;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onTransform: (id: string, patch: Partial<Transform>) => void;
  onEditText: (id: string) => void;
  /** On-screen side of the square canvas. */
  side: number;
  cornerRadius: number;
  playheadMs: number;
  playing: boolean;
  maskMode: MaskToolMode;
  brushSize: number;
  onBrush: (phase: "start" | "move" | "end", p: Point) => void;
  polygonPoints: Point[];
  onPolygonPoint: (p: Point) => void;
  /** Object whose crop frame is being edited. */
  cropId: string | null;
  onCrop: (id: string, crop: CropRect) => void;
  onCommit: () => void;
}

type Layered = { canvas: HTMLCanvasElement; pad: number };

function seek(v: HTMLVideoElement, sec: number): Promise<void> {
  if (Math.abs(v.currentTime - sec) <= 0.04 && v.readyState >= 2) return Promise.resolve();
  return new Promise((res) => {
    const done = () => {
      clearTimeout(timer);
      v.removeEventListener("seeked", done);
      res();
    };
    const timer = setTimeout(done, 1000);
    v.addEventListener("seeked", done);
    v.currentTime = sec;
  });
}

/** One finished bitmap per media object, rebuilt only when something it depends on changes. */
function useLayers(props: Pick<EditorStageProps, "doc" | "assets" | "maskVersion" | "playheadMs" | "playing"> & { painting: boolean }) {
  const { doc, assets, maskVersion, playheadMs, playing, painting } = props;
  const [layers, setLayers] = useState<Record<string, Layered>>({});
  const cache = useRef(new Map<string, { deps: unknown[]; out: Layered }>());

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const next: Record<string, Layered> = {};
      for (const obj of doc.objects) {
        if (obj.type !== "media") continue;
        const asset = assets[obj.asset_id];
        if (!asset) continue;
        const t = obj.keep ? (mapCompToSource(obj.keep, playheadMs) ?? obj.keep.start_ms) : playheadMs;
        let img: CanvasImageSource = asset.image;
        let frame: unknown = null;
        if (asset.gif) frame = img = gifFrameAt(asset.gif.frames, asset.gif.delaysMs, t);
        else if (asset.image instanceof HTMLVideoElement) {
          frame = t;
          // While playing, the video's own clock advances; seeking would stutter.
          if (!playing) await seek(asset.image, t / 1000);
          if (cancelled) return;
        }
        const mask = obj.mask_asset_id ? (assets[obj.mask_asset_id]?.image ?? null) : null;
        // The border is the slow part, so leave it out until the stroke ends.
        const outline = painting ? null : obj.outline;
        const deps = [img, frame, mask, mask && maskVersion, obj.crop, outline];
        const hit = cache.current.get(obj.id);
        if (hit && hit.deps.every((d, i) => d === deps[i])) {
          next[obj.id] = hit.out;
          continue;
        }
        const { canvas, pad } = composeMediaLayer({ ...obj, outline }, img, mask);
        const out = { canvas: toHtmlCanvas(canvas), pad };
        cache.current.set(obj.id, { deps, out });
        next[obj.id] = out;
      }
      for (const id of cache.current.keys()) if (!next[id]) cache.current.delete(id);
      if (!cancelled) setLayers(next);
    })();
    return () => {
      cancelled = true;
    };
  }, [doc, assets, maskVersion, playheadMs, playing, painting]);

  return layers;
}

function measure(obj: TextObject): { w: number; h: number } {
  const ctx = document.createElement("canvas").getContext("2d")!;
  ctx.font = textFont(obj);
  const pad = obj.style.stroke_width;
  return { w: Math.max(obj.font_size / 2, ctx.measureText(obj.text).width) + pad, h: obj.font_size * 1.2 + pad };
}

export function EditorStage(props: EditorStageProps) {
  const { doc, assets, side, selectedId, onSelect, maskMode, brushSize, polygonPoints, cropId, playheadMs } = props;
  const scale = side / CANVAS_SIZE;
  const px = 1 / scale;
  const [font, setFont] = useState(false);
  useEffect(() => {
    let on = true;
    void fontReady().then(() => on && setFont(true));
    return () => {
      on = false;
    };
  }, []);
  const [painting, setPainting] = useState(false);
  const [cursor, setCursor] = useState<Point | null>(null);
  const layers = useLayers({ ...props, painting });
  const stageRef = useRef<Konva.Stage>(null);
  const transformer = useRef<Konva.Transformer>(null);
  const cropDrag = useRef<{ edges: string; media: MediaObject } | null>(null);

  const brushing = maskMode === "add" || maskMode === "remove";
  const interactive = maskMode == null && cropId == null;
  const cropping = cropId ? doc.objects.find((o): o is MediaObject => o.id === cropId && o.type === "media") : undefined;
  const cropAsset = cropping ? assets[cropping.asset_id] : undefined;
  const crop = cropping && cropAsset ? (cropping.crop ?? { x: 0, y: 0, width: cropAsset.width, height: cropAsset.height }) : null;

  useEffect(() => {
    const tr = transformer.current;
    if (!tr) return;
    const node = interactive && selectedId ? stageRef.current?.findOne(`#${CSS.escape(selectedId)}`) : undefined;
    tr.nodes(node ? [node] : []);
    tr.forceUpdate();
    tr.getLayer()?.batchDraw();
  }, [interactive, selectedId, layers, doc, font]);

  const pointer = (): Point | null => {
    const p = stageRef.current?.getPointerPosition();
    return p ? { x: (p.x - STAGE_BLEED) / scale, y: (p.y - STAGE_BLEED) / scale } : null;
  };

  // Strokes and crop drags may end anywhere on the page.
  const latest = useRef(props);
  latest.current = props;
  useEffect(() => {
    const end = () => {
      if (cropDrag.current) {
        cropDrag.current = null;
        latest.current.onCommit();
      }
      setPainting((was) => {
        if (was) queueMicrotask(() => latest.current.onBrush("end", { x: 0, y: 0 }));
        return false;
      });
    };
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    return () => {
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
    };
  }, []);

  function onDown(e: Konva.KonvaEventObject<PointerEvent>) {
    const p = pointer();
    if (!p) return;
    if (maskMode === "polygon") return props.onPolygonPoint(p);
    if (brushing) {
      setCursor(p);
      setPainting(true);
      return props.onBrush("start", p);
    }
    if (interactive && (e.target === e.target.getStage() || e.target.name() === "canvas-bg")) onSelect(null);
  }

  function onMove() {
    const p = pointer();
    if (!p) return;
    if (maskMode) setCursor(p);
    if (painting) props.onBrush("move", p);
    const drag = cropDrag.current;
    if (drag && cropAsset && drag.media.crop) {
      // Measured against the crop at drag start, so the picture does not slide under the pointer.
      const s = canvasToSource(drag.media, { w: cropAsset.width, h: cropAsset.height }, p);
      const c = drag.media.crop;
      let [l, t, r, b] = [c.x, c.y, c.x + c.width, c.y + c.height];
      const min = 8;
      if (drag.edges.includes("w")) l = Math.min(Math.max(0, s.x), r - min);
      if (drag.edges.includes("e")) r = Math.max(Math.min(cropAsset.width, s.x), l + min);
      if (drag.edges.includes("n")) t = Math.min(Math.max(0, s.y), b - min);
      if (drag.edges.includes("s")) b = Math.max(Math.min(cropAsset.height, s.y), t + min);
      props.onCrop(drag.media.id, { x: l, y: t, width: r - l, height: b - t });
    }
  }

  const nodeProps = (obj: MediaObject | TextObject) => ({
    id: obj.id,
    x: obj.transform.x,
    y: obj.transform.y,
    rotation: obj.transform.rotation,
    scaleX: obj.transform.scale_x,
    scaleY: obj.transform.scale_y,
    draggable: interactive,
    listening: interactive,
    onPointerDown: () => onSelect(obj.id),
    onDragEnd: (e: Konva.KonvaEventObject<DragEvent>) => {
      props.onTransform(obj.id, { x: e.target.x(), y: e.target.y() });
      props.onCommit();
    },
    onTransformEnd: (e: Konva.KonvaEventObject<Event>) => {
      const n = e.target;
      props.onTransform(obj.id, {
        x: n.x(),
        y: n.y(),
        scale_x: n.scaleX(),
        scale_y: n.scaleY(),
        rotation: n.rotation(),
      });
      props.onCommit();
    },
  });

  const flat = polygonPoints.flatMap((p) => [p.x, p.y]);
  if (maskMode === "polygon" && cursor && polygonPoints.length) flat.push(cursor.x, cursor.y);

  return (
    <div className={`blob-stage-clip${maskMode ? " is-masking" : ""}`} style={{ width: side, height: side }}>
      <Stage
        ref={stageRef}
        width={side + 2 * STAGE_BLEED}
        height={side + 2 * STAGE_BLEED}
        x={STAGE_BLEED}
        y={STAGE_BLEED}
        scaleX={scale}
        scaleY={scale}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerLeave={() => setCursor(null)}
        style={{ touchAction: "none", margin: -STAGE_BLEED }}
      >
        <Layer
          clipFunc={(ctx) => {
            ctx.beginPath();
            ctx.roundRect(0, 0, CANVAS_SIZE, CANVAS_SIZE, props.cornerRadius * px);
            ctx.closePath();
          }}
        >
          <Rect
            name="canvas-bg"
            width={CANVAS_SIZE}
            height={CANVAS_SIZE}
            fill={doc.canvas.background === "transparent" ? "rgba(0,0,0,0.001)" : doc.canvas.background}
          />
          {cropping && cropAsset && crop && (
            <KonvaImage
              image={cropAsset.image}
              opacity={0.3}
              listening={false}
              x={cropping.transform.x}
              y={cropping.transform.y}
              rotation={cropping.transform.rotation}
              scaleX={cropping.transform.scale_x}
              scaleY={cropping.transform.scale_y}
              offsetX={crop.x + crop.width / 2}
              offsetY={crop.y + crop.height / 2}
            />
          )}
          {doc.objects.map((obj) => {
            if (obj.type === "text") {
              const { w, h } = measure(obj);
              return (
                <Shape
                  key={obj.id}
                  {...nodeProps(obj)}
                  // Konva would measure from the top left; this text is drawn around its centre.
                  ref={(node: Konva.Shape | null) => {
                    if (node) node.getSelfRect = () => ({ x: -w / 2, y: -h / 2, width: w, height: h });
                  }}
                  sceneFunc={(ctx) => drawTextContent(ctx._context as CanvasRenderingContext2D, obj)}
                  hitFunc={(ctx, shape) => {
                    ctx.beginPath();
                    ctx.rect(-w / 2, -h / 2, w, h);
                    ctx.closePath();
                    ctx.fillStrokeShape(shape);
                  }}
                  fill="#000"
                  onDblClick={() => props.onEditText(obj.id)}
                  onDblTap={() => props.onEditText(obj.id)}
                />
              );
            }
            const layer = layers[obj.id];
            if (!layer || (obj.keep && mapCompToSource(obj.keep, playheadMs) == null)) return null;
            return (
              <KonvaImage
                key={obj.id}
                {...nodeProps(obj)}
                image={layer.canvas}
                offsetX={layer.canvas.width / 2}
                offsetY={layer.canvas.height / 2}
              />
            );
          })}
        </Layer>
        <Layer>
          {cropping && crop && (
            <Group
              x={cropping.transform.x}
              y={cropping.transform.y}
              rotation={cropping.transform.rotation}
              scaleX={cropping.transform.scale_x}
              scaleY={cropping.transform.scale_y}
            >
              <Rect
                x={-crop.width / 2}
                y={-crop.height / 2}
                width={crop.width}
                height={crop.height}
                stroke={ACCENT}
                strokeWidth={2}
                strokeScaleEnabled={false}
                listening={false}
              />
              {["nw", "n", "ne", "e", "se", "s", "sw", "w"].map((edges) => (
                <Circle
                  key={edges}
                  name={`crop-${edges}`}
                  x={edges.includes("w") ? -crop.width / 2 : edges.includes("e") ? crop.width / 2 : 0}
                  y={edges.includes("n") ? -crop.height / 2 : edges.includes("s") ? crop.height / 2 : 0}
                  scaleX={1 / cropping.transform.scale_x}
                  scaleY={1 / cropping.transform.scale_y}
                  radius={7 * px}
                  fill="#fff"
                  stroke={ACCENT}
                  strokeWidth={2 * px}
                  hitStrokeWidth={HANDLE * 0.7 * px}
                  onPointerDown={(e) => {
                    e.cancelBubble = true;
                    cropDrag.current = { edges, media: { ...cropping, crop } };
                  }}
                />
              ))}
            </Group>
          )}
          <Transformer
            ref={transformer}
            enabledAnchors={["top-left", "top-right", "bottom-left", "bottom-right"]}
            keepRatio
            flipEnabled={false}
            anchorSize={14}
            anchorCornerRadius={7}
            anchorStroke={ACCENT}
            borderStroke={ACCENT}
            anchorStyleFunc={(a: Konva.Shape) => a.hitStrokeWidth(28)}
            rotateAnchorOffset={28}
            boundBoxFunc={(before, after) => (after.width < 16 || after.height < 16 ? before : after)}
          />
          {maskMode === "polygon" && flat.length >= 4 && (
            <Line points={flat} stroke={ACCENT} strokeWidth={2 * px} closed={polygonPoints.length >= 3} listening={false} />
          )}
          {maskMode === "polygon" &&
            polygonPoints.map((p, i) => <Circle key={i} x={p.x} y={p.y} radius={5 * px} fill={ACCENT} listening={false} />)}
          {brushing && cursor && (
            <Circle
              x={cursor.x}
              y={cursor.y}
              radius={brushSize}
              stroke={ACCENT}
              strokeWidth={2 * px}
              dash={[6 * px, 4 * px]}
              listening={false}
            />
          )}
        </Layer>
      </Stage>
    </div>
  );
}
