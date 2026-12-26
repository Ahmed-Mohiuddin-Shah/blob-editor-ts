# blob-editor

**BLOB Composition** core + React drop-in editor, plus sibling **Print layout** for sticker sheets. Composition source of truth is versioned JSON **v2** (1024×1024) — never Konva/Fabric JSON.

Companion Flutter package: [`blob_editor`](https://pub.dev/packages/blob_editor).

| Entry | Use |
|-------|-----|
| `blob-editor` / `blob-editor/core` | Document ops, validate, render, `prepareSourceMedia` (no React) |
| `blob-editor/react` | `BlobEditor`, `PrintLayout` + CSS |
| `blob-editor/print` | Print document helpers (`pageA4`, `layoutGrid`, …) |
| `blob-editor/encode` | **Node only** — gif/mp4/PDF encode |
| `blob-editor/prepare` | Browser upload compress (`prepareSourceMedia`) |

## Install

```bash
npm install blob-editor
# peer: react, react-dom >= 19
# worker optional: gifenc, ffmpeg-static, pdf-lib
# gif/video encode also needs bytesResolver + omggif (bundled)
```

## Drop-in usage

```tsx
import { BlobEditor } from "blob-editor/react";
import { remapAssetIds } from "blob-editor/core";
import "blob-editor/react/blob-editor.css";

<BlobEditor
  // Leave out sourceAsset to show a file picker (image, GIF or video).
  sourceAsset={file}
  layout="fill"
  title="Create sticker"
  onCancel={() => {}}
  onExport={async ({ document, assets, exports }) => {
    // Upload every file, then point the document at your own ids.
    const ids: Record<string, string> = {};
    for (const a of assets) ids[a.id] = await upload(a.blob);
    await save(remapAssetIds(document, ids), exports.full);
  }}
/>
```

To reopen a saved design, pass `document` and a `resolveAsset` that returns the file behind each id:

```tsx
<BlobEditor
  document={saved}
  resolveAsset={(id) => fetch(`/api/assets/${id}`).then((r) => (r.ok ? r.blob() : null))}
  onExport={onExport}
/>
```

### Props

| Prop | Meaning |
|------|---------|
| `sourceAsset?` | Main image, GIF or video: URL, `File` or `Blob`. |
| `document?` | Saved composition JSON. Older versions are upgraded. |
| `resolveAsset?` | `(id) => Blob \| URL \| null`, or a promise of one. Needed to reopen cutouts and added images. |
| `prepareAsset?` | `(file) => Blob`, or a promise of one. Runs on files picked in the editor, for example to compress them to your upload limit. |
| `onExport` | `{ document, assets, exports: { chat, thumbnail, full }, mask?, meta? }`. May return a promise; if it rejects, the editor shows the error's message and keeps the work. |
| `onCancel?` | Shows a back button. |
| `onDirtyChange?` | Called when there are, or are no longer, unsaved edits. Use it to warn before leaving. |
| `layout?` | `"inline"` (default) sizes to its content. `"fill"` takes the height of its container. |
| `title?`, `exportLabel?`, `cancelLabel?` | Text in the top bar. |
| `primary`, `onPrimary`, `secondary`, `onSecondary` | Accent colours. |
| `themeMode` | `"light"`, `"dark"` or `"system"` (default). |
| `blocky` | `true` for square corners. |
| `maxDurationMs?` | GIF and video limit. Default 10 000. |

`assets` entries are `{ id, blob, kind, role, width, height }`, where `role` is `"primary"`, `"overlay"` or `"mask"`.

### Matching your site

Accent colours are props. Neutral colours are CSS variables you can point at your own:

```css
.my-app .blob-editor {
  --blob-bg: var(--page);
  --blob-surface: var(--card);
  --blob-control: var(--chip);
  --blob-fg: var(--text);
  --blob-muted: var(--text-soft);
  --blob-line: var(--border);
}
```

### Longer (or shorter) duration cap

```tsx
<BlobEditor
  maxDurationMs={15_000} // optional; default 10_000
  onExport={({ document, exports }) => { /* ... */ }}
/>

// Match prepare + encode when you raise the cap:
await prepareSourceMedia(file, { maxDurationMs: 15_000, onProgress });
await encodeComposition(doc, frameResolver, bytesResolver, { maxDurationMs: 15_000 });
```

Pass the **same** `maxDurationMs` to `validateDocument(doc, { maxDurationMs })` when loading remixed docs over 10s.

### Cutout (images)

- **Erase** and **Restore** paint on the picture.
- **Shape** keeps the area inside the points you tap.
- **White sticker border** draws an outline around what is left.

A mask covers the whole source image (up to 2048 px on its longest side) and stores the cutout in its alpha channel. The border is not part of it.

### Layout

Wide containers show tools, canvas and size previews side by side. Narrow ones keep the canvas in view, with tools at the bottom and previews behind a button. This follows the container's width, not the window's.

## Core (no React)

```ts
import {
  validateDocument,
  createFromSource,
  renderFrame,
  renderExports,
  remixDeepCopy,
  EXPORT_SIZES,
} from "blob-editor/core";
```

- `EXPORT_SIZES`: `{ chat: 128, thumbnail: 256, full: 1024 }`
- `renderFrame(doc, tMs, resolver)` — shared draw at composition time
- Preview stills ≡ `renderExports` (t=0)

## Encode (Node worker only)

```ts
import { encodeComposition, encodePrint } from "blob-editor/encode";

const payload = await encodeComposition(doc, frameResolver, bytesResolver, {
  maxDurationMs: 15_000, // optional; required if duration_ms > 10_000
});
// payload.exports: chat, thumbnail, full, mask?, gif?, video?
// Budgets: stills ≤2MB, gif-source ≤3MB, muted/silent video GIF ≤12MB, mp4 ≤12MB
// duration ≤ maxDurationMs (default 10s; hosts typically pass 20_000 for video)
```

Kind-gated format matrix for the three size slots (`EXPORT_SIZES` / `CANVAS_SIZE`):

| Primary kind | chat (128) | thumbnail (256) | full (1024) |
|---|---|---|---|
| **IMAGE** | still (PNG→WebP/JPEG ladder) | still | still |
| **GIF** | `image/gif` | `image/gif` | `image/gif` (edge may shrink under budget) |
| **VIDEO**, unmuted **and** source has audio | `video/mp4` | silent `image/gif` | `video/mp4` |
| **VIDEO**, `mute_source` true **or** no audio stream | `image/gif` | `image/gif` | `image/gif` |

- `meta.mimeTypes.chat|thumbnail|full` match the actual bytes in each slot.
- `meta.firstFramePng` — still first-frame PNG @ full canvas (never gif/mp4); for host WhatsApp OG.
- `exports.gif` / `exports.video` are **aliases** for type detection / storyboard:
  - **VIDEO with sound:** `gif` = thumbnail GIF; `video` = full MP4
  - **VIDEO muted or silent:** `gif` = full GIF (same bytes as `exports.full`); no `video` key
  - **GIF:** `gif` = full GIF (same bytes as `exports.full`)
  - **IMAGE:** no `gif` / `video` keys
- GIF-source stickers stay ≤3 MB and the default 10 s cap. Muted/silent video GIFs use ≤12 MB and the host video duration cap. If that GIF cannot fit 12 MB, encode throws.

### Prepare before upload (browser)

```ts
import { prepareSourceMedia } from "blob-editor/prepare";
// or: import { prepareSourceMedia } from "blob-editor/core";

const { file, kind, width, height, durationMs } = await prepareSourceMedia(pickedFile, {
  maxDurationMs: 15_000, // optional; default 10_000
  onProgress: ({ phase, ratio }) => {
    // BusyButton: phase decode | compress | done, ratio 0–1
  },
});
// file is under the same caps as encode derivatives
```

**Breaking (0.2):** animated gif/video encode requires a working `bytesResolver` that returns original file bytes. `frameResolver` alone is not enough in Node (no `HTMLVideoElement`). Optional worker deps: `gifenc`, `ffmpeg-static`. Runtime dep `omggif` decodes GIF frames for encode + browser scrub.

When `audio.mute_source === false` and the source has an audio stream, composed mp4 keeps trimmed source audio. No replacement soundtrack mux. New videos default to unmuted. Mute, or a source with no audio, encodes as GIF instead of silent MP4. The editor opens a silent source with `mute_source: true` and hides the Sound tool.

```ts
const sheet = await encodePrint(printDoc, bytesResolver, { formats: ["png", "pdf"] });
// sheet.exports.png — raster; sheet.exports.pdf — embedded source PNGs

import { combinePdfs, combinePngsGrid } from "blob-editor/encode";
const packPdf = await combinePdfs([sheetA.pdf, sheetB.pdf]);
const contact = await combinePngsGrid([sheetA.png, sheetB.png]); // even grid
```

Do **not** import `blob-editor/encode` in the browser bundle.

**Register the text font on the server.** Browsers load Anton with the editor, but a server canvas falls back to any installed font. The package ships the file:

```ts
import { createRequire } from "node:module";
import { GlobalFonts } from "@napi-rs/canvas"; // node-canvas: registerFont(path, { family: "Anton" })

const font = createRequire(import.meta.url).resolve("blob-editor/fonts/Anton-Regular.ttf");
GlobalFonts.registerFromPath(font, "Anton");
```

## Print layout

Drop-in page composer (A4 / A5 / custom mm). Document stores `asset_id` refs; host resolves sticker PNGs.

```tsx
import { PrintLayout } from "blob-editor/react";
import { pageA4, layoutGrid } from "blob-editor/print";

<PrintLayout
  assets={[{ id: "s1", label: "Cat", thumbUrl }]}
  resolveAsset={async (id) => loadImage(urlFor(id))}
  onExport={({ document, previewPng }) => { /* persist; worker encodePrint for PDF */ }}
/>
```

## Document sketch (v2)

`version: 2`, `canvas` 1024², `duration_ms`, `fps`, `audio: { mute_source } | null`, `objects[]` with media `kind` / single `keep` trim / `mask_asset_id` / `outline`. Snake_case JSON (`scale_x`, `asset_id`, `start_ms`, …).

Host flow: UI exports document + client stills and `assets` → POST to server → worker `encodeComposition` applies the format matrix (and alias `gif`/`video` when present).

## License

MIT
