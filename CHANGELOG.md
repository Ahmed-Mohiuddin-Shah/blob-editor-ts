# Changelog

## 0.6.1

### Fixed

- `encodeComposition` no longer runs out of memory on long videos. Frames are kept on disk and read one at a time, so memory use no longer grows with the length of the video. The files it makes are unchanged.
- A GIF attempt stops as soon as it is over its size limit, instead of being built to the end.
- GIF encoding lets timers and network messages through between frames, so a host can keep a job's lease alive.
- Videos tagged with the meaningless colour matrix "reserved" encode instead of failing with `no PNG for seek 0ms`.
- When a video can't be read, the error says why, in FFmpeg's own words.

## 0.6.0

### Encode format matrix

- **Muted or silent video** (`audio.mute_source` true, or the source has no audio stream): chat / thumbnail / full are `image/gif`. `exports.video` is omitted. GIF budget is **≤12 MB** (same ceiling as MP4). Encode fails if it cannot fit 12 MB; it does not fall back to the 3 MB GIF-source cap. Duration follows the host video cap (`maxDurationMs`, typically 20 000).
- **Unmuted video with an audio stream:** unchanged — thumbnail silent `image/gif`, chat + full `video/mp4`.
- **GIF-source stickers:** unchanged — 10 s default / ≤3 MB.

### Editor

- A video with no audio track is opened with `mute_source: true`. The Sound tool is hidden so it cannot be unmuted.

## 0.5.0

### Fixed

- Added images are no longer lost: `onExport` now gives you every file the design uses, in `assets`.
- Reopening a design restores its cutouts and added images, through the new `resolveAsset` prop.
- Cutouts stay in place when the image is cropped, and brush and shape tools work on rotated images.
- Undo reverts brush strokes. A colour drag is one undo step.
- Text sits in the same place in the editor and in the export. The sticker border shows in the editor.
- Meme text always uses the bundled Anton font at the same height in browsers and on the server. Servers must register Anton with their canvas library; see the README.
- Files that can't be opened, and saves that fail, show a message instead of an empty editor.
- Works under React StrictMode.
- `PrintLayout`: adding stickers keeps the layout, stickers load once, the page size button matches the loaded page, and stickers keep their proportions.

### Added

- `BlobEditor`: `resolveAsset`, `prepareAsset`, `layout="fill"`, `title`, `exportLabel`, `cancelLabel`, `onDirtyChange`.
- `PrintLayout`: undo, keyboard move and delete, `title`, `exportLabel`, `cancelLabel`, `trayActions`, `onDirtyChange`.
- `onExport` may return a promise. The button stays busy, and a rejection's message is shown in the editor.
- Crop handles on the picture, and resize and rotate handles on every object.
- `collectAssetIds` and `remapAssetIds` in core.

### Changed

- New look: flat surfaces, icons, and one layout for phones, tablets and desktops. The frosted glass style is gone for every host. `blocky` and the colour props still work.
- `mask` in the export payload is now the plain cutout, the same size as the source image and without the border. Masks saved by older versions still open correctly. Prefer `assets`, which has one mask per image.
- React 19 is required. `react-konva` 19 already needed it; the old peer range was wrong.
- `require("blob-editor")` resolves on Node 22.12 or later. The package is still ES modules only.

## 0.4.1

- **Encode duration:** sample only until source/keep ends (`maxDurationMs` is a trim cap, not a pad target). GIF budget frame-drops keep total delay (`delayCs` up to 655). ffmpeg `-t` is `frameCount / fps`.

## 0.4.0

### Encode format matrix

- **IMAGE:** chat / thumbnail / full remain stills (PNG→WebP/JPEG ladder).
- **GIF:** chat (128) / thumbnail (256) / full (≤1024, budget may shrink) are `image/gif`.
- **VIDEO:** thumbnail is silent `image/gif` @256; chat @128 and full @1024 are `video/mp4`.
- `meta.firstFramePng` — first-frame still PNG for host WhatsApp OG (never gif/mp4).
- `exports.gif` / `exports.video` alias thumbnail GIF / full MP4 for type detection.
- `encodeGifUnderBudget(..., maxBytes?, maxEdge?)` — optional max edge per size slot.

## 0.3.0

### Fixes

- **Video preview audio:** Timeline play drives `HTMLVideoElement.play()` and syncs mute from `audio.mute_source` (was always muted + seek-only, so unmuting had no effect).
- **Smooth video play:** Skip seek-per-frame while playing; scrub still seeks when paused.

### Features

- **Video Settings** tool pill with `VideoSettingsInspector` (mute / remove original sound).
- **Remove** selected text or overlay (button + Delete/Backspace); primary media cannot be removed.
- **`maxDurationMs`** optional override (default 10 000) on `BlobEditor`, `createFromSource` / `syncDurationFromPrimary` / `setDuration`, `validateDocument`, `prepareSourceMedia`, and `encodeComposition`.
- New videos default to **`mute_source: false`** (sound on).

## 0.2.1

### Fixes

- **Video ENOENT:** `extractVideoFrame` verifies PNG exists and is non-empty after ffmpeg; retries accurate `-ss` (after `-i`), clamps seek near EOF, then reuses last good cached frame. Composition sample times avoid exact `duration_ms`.
- **GIF bloat:** Animated GIF derivatives encode at ≤512² with a shared palette and iterative color/frame reduction until ≤3 MB (no more naive 1024² × per-frame 256).

### Encode budgets

- Stills (chat / thumbnail / full): ≤2 MB each (WebP/JPEG ladder when PNG is too large).
- GIF: ≤3 MB.
- Video mp4: ≤10 s (unchanged) and ≤12 MB (CRF ladder).

### Features

- **`prepareSourceMedia(file, { onProgress })`** — browser helper (`blob-editor/prepare` or `blob-editor/core`) compresses image/gif/video under the same caps before upload. Progress phases: `decode` | `compress` | `done`.

## 0.2.0

### Fixes

- **GIF animate:** React stage + encode decode multi-frame GIF bytes (`omggif`); scrub playhead changes pixels; `duration_ms` / fps from GIF delays (clamped ≤10s).
- **Video encode black:** `encodeComposition` uses `bytesResolver` to extract video frames via ffmpeg at `mapCompToSource` times, then draws through the same `renderFrame` crop/transform/text path.
- **GIF encode static:** same path — source frames from bytes, not a first-frame still.

### Encode contract

- **Requires a working `bytesResolver` for gif/video** (original file bytes). Do not rely on host-decoding into `frameResolver` for Node.
- Video compositions also emit `exports.gif` (silent composed preview).
- `mute_source: false` preserves trimmed source audio on mp4; muted stays `-an`. No soundtrack mux.
- Stills (chat/thumbnail/full) use the first composed frame (non-black when bytes resolve).

### Dependencies

- Added runtime dependency `omggif`.
- Optional: `gifenc`, `ffmpeg-static` (unchanged).

## 0.1.0

- Initial release.
