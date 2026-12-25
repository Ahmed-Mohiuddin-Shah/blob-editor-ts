import type { CompositionDocument } from "../core/types.js";
import { CheckField } from "./controls.js";

export interface VideoSettingsInspectorProps {
  doc: CompositionDocument;
  onMuteChange: (mute: boolean) => void;
  onCommit: () => void;
}

/** Video-only: mute original sound. */
export function VideoSettingsInspector({ doc, onMuteChange, onCommit }: VideoSettingsInspectorProps) {
  if (!doc.objects.some((o) => o.type === "media" && o.kind === "video")) return null;
  return (
    <CheckField
      checked={doc.audio?.mute_source ?? false}
      onChange={(mute) => {
        onMuteChange(mute);
        onCommit();
      }}
    >
      Remove original sound
    </CheckField>
  );
}
