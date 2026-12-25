import { EXPORT_SIZES } from "../core/sizes.js";

type SizeKey = keyof typeof EXPORT_SIZES;

export interface PreviewStripProps {
  urls: { chat?: string; thumbnail?: string; full?: string };
}

const LABELS: Record<SizeKey, string> = { chat: "Chat", thumbnail: "Thumbnail", full: "Full size" };
/** Shown size, not the real pixels; keeps the order readable while the strip fits. */
const SHOWN: Record<SizeKey, number> = { chat: 48, thumbnail: 80, full: 136 };

export function PreviewStrip({ urls }: PreviewStripProps) {
  return (
    <div className="blob-previews" role="group" aria-label="Size previews">
      {(Object.keys(EXPORT_SIZES) as SizeKey[]).map((key) => (
        <figure key={key}>
          <div className="blob-preview-frame" style={{ width: SHOWN[key], height: SHOWN[key] }}>
            {urls[key] && <img src={urls[key]} alt={`${LABELS[key]} preview`} />}
          </div>
          <figcaption>
            {LABELS[key]} <span>{EXPORT_SIZES[key]}px</span>
          </figcaption>
        </figure>
      ))}
    </div>
  );
}
