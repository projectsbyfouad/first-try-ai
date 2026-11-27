import { IconChevronDown } from "@tabler/icons-react";
import { useMemo, useState } from "react";
import { ImageDetailModal } from "../components/ImageDetailModal";
import { ImageMasonry } from "../components/ImageMasonry";
import { ALL_IMAGES } from "../catalog/gallery";

const PAGE_SIZE = 50;

export function GalleryPage() {
  const [visible, setVisible] = useState(PAGE_SIZE);
  const [activeId, setActiveId] = useState<string | null>(null);

  const shown = useMemo(() => ALL_IMAGES.slice(0, visible), [visible]);
  const active = ALL_IMAGES.find((img) => img.id === activeId) ?? null;
  const hasMore = visible < ALL_IMAGES.length;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-end justify-between border-b border-line px-4 py-3 md:px-6">
        <div>
          <h1 className="font-serif text-2xl md:text-3xl">Gallery</h1>
          <p className="text-[12px] text-ink-muted">
            Newest first · images only · {ALL_IMAGES.length} generated
          </p>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <ImageMasonry images={shown} onSelect={setActiveId} />
        {hasMore && (
          <div className="flex justify-center pb-10 pt-2">
            <button
              onClick={() => setVisible((n) => Math.min(n + PAGE_SIZE, ALL_IMAGES.length))}
              className="inline-flex items-center gap-1.5 rounded-full bg-ink px-5 py-2.5 text-sm text-paper hover:bg-ink/90"
            >
              <IconChevronDown size={16} stroke={1.75} />
              Load more
            </button>
          </div>
        )}
      </div>

      {active && <ImageDetailModal image={active} onClose={() => setActiveId(null)} />}
    </div>
  );
}
