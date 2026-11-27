import { IconSquare, IconSquareCheckFilled } from "@tabler/icons-react";
import type { GalleryImage } from "../catalog/gallery";

// Shared gallery grid for viewing images and selecting them into idea
// collections; selection props are optional so read-only use stays simple.
export function ImageMasonry({
  images,
  onSelect,
  selectedIds,
  selectable,
}: {
  images: GalleryImage[];
  onSelect: (id: string) => void;
  selectedIds?: Set<string>;
  selectable?: boolean;
}) {
  return (
    <div className="columns-2 gap-2 p-2 sm:columns-3 sm:gap-2.5 sm:p-3 md:columns-4 lg:columns-5 lg:gap-3 lg:p-4 xl:columns-7">
      {images.map((img) => {
        const on = selectedIds?.has(img.id);
        return (
          <button
            key={img.id}
            type="button"
            onClick={() => onSelect(img.id)}
            className={`relative mb-2 block w-full break-inside-avoid overflow-hidden rounded-lg bg-paper-2 sm:mb-2.5 lg:mb-3 ${
              on ? "ring-2 ring-indigo ring-offset-2 ring-offset-paper" : ""
            }`}
          >
            <img
              src={img.url}
              alt=""
              className="block w-full object-cover transition duration-300 hover:brightness-95"
            />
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
