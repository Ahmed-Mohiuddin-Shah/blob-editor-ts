import { Crop, ImagePlus, Move, PaintBucket, Scissors, Type, Volume2, type LucideIcon } from "lucide-react";

export type ToolId = "transform" | "crop" | "cutout" | "text" | "image" | "canvas" | "video";

const ICONS: Record<string, LucideIcon> = {
  transform: Move,
  crop: Crop,
  cutout: Scissors,
  text: Type,
  image: ImagePlus,
  canvas: PaintBucket,
  video: Volume2,
};

export interface ToolNavItem<T extends string = ToolId> {
  id: T;
  label: string;
  available: boolean;
  icon?: LucideIcon;
}

export interface ToolNavProps<T extends string = ToolId> {
  tools: ToolNavItem<T>[];
  active: T | null;
  onSelect: (id: T) => void;
  label?: string;
}

/** Tool switcher: a column on wide layouts, a bottom bar on narrow ones (CSS). */
export function ToolNav<T extends string = ToolId>({ tools, active, onSelect, label = "Editor tools" }: ToolNavProps<T>) {
  return (
    <nav className="blob-tool-nav" aria-label={label}>
      {tools
        .filter((t) => t.available)
        .map((t) => {
          const Icon = t.icon ?? ICONS[t.id];
          return (
            <button
              key={t.id}
              type="button"
              aria-pressed={active === t.id}
              className={`blob-tool-nav-item${active === t.id ? " is-active" : ""}`}
              onClick={() => onSelect(t.id)}
            >
              {Icon && <Icon size={20} strokeWidth={1.75} aria-hidden />}
              <span>{t.label}</span>
            </button>
          );
        })}
    </nav>
  );
}
