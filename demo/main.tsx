import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { BlobEditor, PrintLayout, type ThemeMode } from "../src/react";
import "../src/react/blob-editor.css";

// ?editor=composition|print &theme=light|dark|system &layout=fill|inline &sample=1
const params = new URLSearchParams(location.search);
const editor = params.get("editor") === "print" ? "print" : "composition";
const theme = (params.get("theme") ?? "system") as ThemeMode;
const layout = params.get("layout") === "inline" ? "inline" : "fill";
const link = (changes: Record<string, string>) => `?${new URLSearchParams({ ...Object.fromEntries(params), ...changes })}`;

function draw(color: string, w: number, h: number) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d")!;
  g.fillStyle = color;
  g.beginPath();
  g.ellipse(w / 2, h / 2, w * 0.42, h * 0.42, 0.2, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = "#fff";
  for (const x of [0.38, 0.62]) {
    g.beginPath();
    g.arc(w * x, h * 0.42, w * 0.06, 0, Math.PI * 2);
    g.fill();
  }
  return c;
}

const stickers = Object.entries({ Pink: "#f10ea0", Orange: "#e95214", Teal: "#0aabb5", Violet: "#7c3aed", Lime: "#84cc16" }).map(
  ([label, color], i) => ({ id: label.toLowerCase(), label, canvas: draw(color, 256, i % 2 ? 180 : 256) }),
);

function App({ sample }: { sample?: Blob }) {
  const [log, setLog] = useState("");
  return (
    <>
      <nav className="demo-bar">
        <a href={link({ editor: "composition" })}>Sticker editor</a>
        <a href={link({ editor: "print" })}>Print sheet</a>
        <a href={link({ theme: "light" })}>Light</a>
        <a href={link({ theme: "dark" })}>Dark</a>
        <a href={link({ layout: layout === "fill" ? "inline" : "fill" })}>{layout === "fill" ? "Inline" : "Fill"}</a>
        <a href={link({ sample: "1" })}>Sample image</a>
      </nav>
      <div className={`demo-host is-${layout}`}>
        {editor === "composition" ? (
          <BlobEditor
            themeMode={theme}
            layout={layout}
            title="Create sticker"
            exportLabel="Next"
            sourceAsset={sample}
            onCancel={() => history.back()}
            onExport={(p) => {
              Object.assign(window, { lastExport: p }); // for scripted checks
              setLog(JSON.stringify({ assets: p.assets.map(({ blob, ...a }) => ({ ...a, size: blob.size })), document: p.document }, null, 2));
            }}
          />
        ) : (
          <PrintLayout
            themeMode={theme}
            title="New sheet"
            assets={stickers.map((s) => ({ id: s.id, label: s.label }))}
            resolveAsset={(id) => stickers.find((s) => s.id === id)?.canvas ?? null}
            onCancel={() => history.back()}
            onExport={(p) => setLog(`${p.document.items.length} stickers, ${p.previewPng.size} byte preview`)}
          />
        )}
      </div>
      {log && <pre>{log}</pre>}
    </>
  );
}

if (theme === "dark" || (theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches)) document.body.classList.add("dark");
const root = createRoot(document.getElementById("root")!);
const start = (sample?: Blob) =>
  root.render(
    <StrictMode>
      <App sample={sample} />
    </StrictMode>,
  );
if (params.has("sample")) draw("#f10ea0", 900, 600).toBlob((b) => start(b!));
else start();
