import { IconSquare, IconSquareCheckFilled } from "@tabler/icons-react";
import { formatWhen, type GalleryImage } from "../catalog/gallery";

const COLUMN_LAYOUTS = {
  // Ideas collections sit beside a sidebar, so cap width at five columns on xl.
  5: "columns-2 gap-2 p-2 sm:columns-3 sm:gap-2.5 sm:p-3 md:columns-4 lg:columns-5 lg:gap-3 lg:p-4",
  7: "columns-2 gap-2 p-2 sm:columns-3 sm:gap-2.5 sm:p-3 md:columns-4 lg:columns-5 lg:gap-3 lg:p-4 xl:columns-7",
} as const;

// Shared gallery grid for viewing images and selecting them into idea
// collections; selection props are optional so read-only use stays simple.
export function ImageMasonry({
  images,
  onSelect,
  selectedIds,
  selectable,
  captionForImage,
  maxColumns = 7,
}: {
  images: GalleryImage[];
  onSelect: (id: string) => void;
  selectedIds?: Set<string>;
  selectable?: boolean;
  captionForImage?: (image: GalleryImage) => string;
  maxColumns?: 5 | 7;
}) {
  const layout = maxColumns === 5 ? COLUMN_LAYOUTS[5] : COLUMN_LAYOUTS[7];
  return (
    <div className={layout}>
      {images.map((img) => {
        const on = selectedIds?.has(img.id);
        const caption = captionForImage?.(img);
        // Give each image action context in screen readers; selectable uses
        // toggle semantics while the read-only gallery opens image details.
        const accessibleName = `${selectable ? (on ? "Remove" : "Select") : "View"} image: ${
          img.prompt || "Untitled prompt"
        }, generated ${formatWhen(img.generatedAt)}${caption ? `; ${caption}` : ""}`;
        return (
          <button
            key={img.id}
            type="button"
            onClick={() => onSelect(img.id)}
            aria-label={accessibleName}
            title={accessibleName}
            aria-pressed={selectable ? on : undefined}
            className={`relative mb-2 block w-full break-inside-avoid overflow-hidden rounded-lg bg-paper-2 sm:mb-2.5 lg:mb-3 ${
              on ? "ring-2 ring-indigo ring-offset-2 ring-offset-paper" : ""
            }`}
          >
            <img
              src={img.url}
              alt=""
              className="block w-full object-cover transition duration-300 hover:brightness-95"
            />
            {caption && (
              <span className="block border-t border-line px-2.5 py-2 text-left text-[11px] leading-relaxed text-ink-muted">
                {caption}
              </span>
            )}
            {selectable && (
              <span className="absolute right-2 top-2 rounded bg-paper/80 p-0.5 text-ink">
                {on ? (
                  <IconSquareCheckFilled size={16} stroke={1.75} className="text-indigo" />
                ) : (
                  <IconSquare size={16} stroke={1.75} />
                )}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
