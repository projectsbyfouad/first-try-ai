import { IconChevronDown } from "@tabler/icons-react";
import { useEffect, useState } from "react";
import { ImageDetailModal } from "../components/ImageDetailModal";
import { ImageMasonry } from "../components/ImageMasonry";
import type { GalleryImage } from "../catalog/gallery";

const PAGE_SIZE = 4;

// Load a small first page to make the pagination control visible even for a
// short gallery; subsequent pages append so every generated image is reachable.
export function GalleryPage() {
  const [images, setImages] = useState<GalleryImage[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [activeId, setActiveId] = useState<string | null>(null);

  async function loadImages(offset: number) {
    // Offset zero replaces the gallery after a refresh; later offsets append
    // results while normalizing nullable prompts and timestamp strings.
    setLoading(true);
    setError("");
    try {
      const response = await fetch(`/api/images?limit=${PAGE_SIZE}&offset=${offset}`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not load the gallery.");
      const loaded: GalleryImage[] = data.images.map((image: GalleryImage) => ({
        ...image,
        prompt: image.prompt ?? "",
        generatedAt: new Date(image.generatedAt),
      }));
      setImages((prev) => offset === 0 ? loaded : [...prev, ...loaded]);
      setTotal(data.total);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load the gallery.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadImages(0);
  }, []);

  const active = images.find((img) => img.id === activeId) ?? null;
  // Compare loaded count with the server's total to decide whether another
  // page can be requested without guessing from the returned batch size.
  const hasMore = images.length < total;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-end justify-between border-b border-line px-4 py-3 md:px-6">
        <div>
          <h1 className="font-serif text-2xl md:text-3xl">Gallery</h1>
          <p className="text-[12px] text-ink-muted">
            Newest first · images only · {total} generated · {images.length} loaded
          </p>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {error && <p role="alert" className="m-4 rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</p>}
        {!loading && !error && images.length === 0 && (
          <p className="px-4 py-16 text-center text-sm text-ink-muted">Your generated images will appear here.</p>
        )}
        <ImageMasonry images={images} onSelect={setActiveId} />
        {hasMore && (
          <div className="flex justify-center pb-10 pt-2">
            <button
              onClick={() => void loadImages(images.length)}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-full bg-ink px-5 py-2.5 text-sm text-paper hover:bg-ink/90"
            >
              <IconChevronDown size={16} stroke={1.75} />
              {loading ? "Loading…" : `Load more · ${total - images.length} remaining`}
            </button>
          </div>
        )}
      </div>

      {active && <ImageDetailModal image={active} onClose={() => setActiveId(null)} />}
    </div>
  );
}
