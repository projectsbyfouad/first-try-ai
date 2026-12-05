import { IconChevronDown, IconLoader2, IconTrash } from "@tabler/icons-react";
import { useEffect, useRef, useState } from "react";
import { deleteGalleryImages } from "../catalog/deleteImages";
import { ConfirmDeleteModal } from "../components/ConfirmDeleteModal";
import { ImageDetailModal } from "../components/ImageDetailModal";
import { ImageMasonry } from "../components/ImageMasonry";
import type { GalleryImage } from "../catalog/gallery";

const PAGE_SIZE = 50;

// Load the most recent 50 images by default; subsequent pages append 50 more
// so every generated image is reachable.
export function GalleryPage() {
  const [images, setImages] = useState<GalleryImage[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [activeId, setActiveId] = useState<string | null>(null);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  /** Tracks the single image ID awaiting UI delete confirmation from the detail modal. */
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [bulkConfirm, setBulkConfirm] = useState(false);
  // The cursor is the oldest row returned by the server, not the oldest row
  // still on screen. Deleting a loaded image must not move it, or the next
  // page skips or repeats rows that shifted into the offset gap.
  const cursorRef = useRef<{ generatedAt: string; id: string } | null>(null);
  const loadLockRef = useRef(false);

  async function loadImages(reset: boolean) {
    if (loadLockRef.current) return;
    loadLockRef.current = true;
    setLoading(true);
    setError("");
    const cursor = reset ? null : cursorRef.current;
    try {
      const params = new URLSearchParams({ limit: String(PAGE_SIZE) });
      if (cursor) {
        params.set("before", cursor.generatedAt);
        params.set("beforeId", cursor.id);
      }
      const response = await fetch(`/api/images?${params}`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not load the gallery.");
      const rows = Array.isArray(data.images) ? data.images : [];
      const loaded: GalleryImage[] = rows.map((image: GalleryImage & { generatedAt: string | Date }) => ({
        ...image,
        prompt: image.prompt ?? "",
        generatedAt: new Date(image.generatedAt),
      }));
      const oldest = rows[rows.length - 1] as { id?: string; generatedAt?: string } | undefined;
      if (oldest?.id && oldest.generatedAt) {
        cursorRef.current = { id: oldest.id, generatedAt: String(oldest.generatedAt) };
      } else if (reset) {
        cursorRef.current = null;
      }
      setImages((prev) => (reset ? loaded : [...prev, ...loaded]));
      setTotal(data.total);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load the gallery.");
    } finally {
      loadLockRef.current = false;
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadImages(true);
  }, []);

  const active = images.find((img) => img.id === activeId) ?? null;
  const hasMore = images.length < total;

  function toggleSelect(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function exitSelectMode() {
    setSelectMode(false);
    setSelectedIds(new Set());
    setBulkConfirm(false);
    setDeleteError("");
  }

  function removeFromGallery(deletedIds: string[]) {
    const removed = new Set(deletedIds);
    setImages((prev) => prev.filter((img) => !removed.has(img.id)));
    setTotal((prev) => Math.max(0, prev - deletedIds.length));
    setSelectedIds((prev) => {
      const next = new Set(prev);
      deletedIds.forEach((id) => next.delete(id));
      return next;
    });
    if (activeId && removed.has(activeId)) setActiveId(null);
  }

  async function deleteOne(id: string) {
    setDeleting(true);
    setDeleteError("");
    try {
      const deleted = await deleteGalleryImages([id]);
      removeFromGallery(deleted);
      setPendingDeleteId(null);
      setActiveId(null);
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : "Could not delete this image.");
    } finally {
      setDeleting(false);
    }
  }

  async function deleteSelected() {
    const ids = [...selectedIds];
    if (!ids.length) return;
    setDeleting(true);
    setDeleteError("");
    try {
      const deleted = await deleteGalleryImages(ids);
      removeFromGallery(deleted);
      setBulkConfirm(false);
      exitSelectMode();
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : "Could not delete selected images.");
    } finally {
      setDeleting(false);
    }
  }

  function onMasonrySelect(id: string) {
    if (selectMode) toggleSelect(id);
    else setActiveId(id);
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-line px-4 py-3 md:px-6">
        <div>
          <h1 className="font-serif text-2xl md:text-3xl">Gallery</h1>
          <p className="text-[12px] text-ink-muted">
            Newest first · images only · {total} generated · {images.length} loaded
            {selectMode ? ` · ${selectedIds.size} selected` : ""}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {selectMode ? (
            <>
              <button
                type="button"
                onClick={exitSelectMode}
                className="rounded-full border border-line px-4 py-2 text-sm hover:bg-paper-2"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={selectedIds.size === 0 || deleting}
                onClick={() => setBulkConfirm(true)}
                className="inline-flex items-center gap-1.5 rounded-full bg-red-600 px-4 py-2 text-sm text-white hover:bg-red-700 disabled:opacity-40"
              >
                <IconTrash size={16} stroke={1.75} />
                Delete {selectedIds.size > 0 ? selectedIds.size : ""}
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => {
                setSelectMode(true);
                setDeleteError("");
              }}
              className="rounded-full border border-line px-4 py-2 text-sm hover:bg-paper-2"
            >
              Select
            </button>
          )}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {error && (
          <p role="alert" className="m-4 rounded-xl bg-red-50 p-3 text-sm text-red-700">
            {error}
          </p>
        )}
        {deleteError && (
          <p role="alert" className="mx-4 mt-4 rounded-xl bg-red-50 p-3 text-sm text-red-700">
            {deleteError}
          </p>
        )}
        {!loading && !error && images.length === 0 && (
          <p className="px-4 py-16 text-center text-sm text-ink-muted">
            Your generated images will appear here.
          </p>
        )}
        <ImageMasonry
          images={images}
          selectable={selectMode}
          selectedIds={selectedIds}
          onSelect={onMasonrySelect}
        />
        {hasMore && (
          <div className="flex justify-center pb-10 pt-2">
            <button
              onClick={() => void loadImages(false)}
              disabled={loading}
              aria-busy={loading}
              className="inline-flex items-center gap-1.5 rounded-full bg-ink px-5 py-2.5 text-sm text-on-ink hover:bg-ink/90 disabled:opacity-60"
            >
              {loading ? (
                <IconLoader2 size={16} stroke={1.75} className="animate-spin" />
              ) : (
                <IconChevronDown size={16} stroke={1.75} />
              )}
              {loading ? "Loading…" : `Load more · ${total - images.length} remaining`}
            </button>
          </div>
        )}
      </div>

      {active && (
        <ImageDetailModal
          image={active}
          onClose={() => setActiveId(null)}
          onDelete={() => {
            setDeleteError("");
            setPendingDeleteId(active.id);
          }}
          deleting={deleting}
        />
      )}

      {pendingDeleteId && (
        <ConfirmDeleteModal
          title="Delete image?"
          description="This permanently removes this image from your gallery. This action can’t be undone."
          pending={deleting}
          error={deleteError}
          onCancel={() => {
            setPendingDeleteId(null);
            setDeleteError("");
          }}
          onConfirm={() => void deleteOne(pendingDeleteId)}
        />
      )}

      {bulkConfirm && (
        <div
          className="fixed inset-0 z-30 flex items-center justify-center bg-ink/50 p-4"
          onClick={() => {
            if (!deleting) setBulkConfirm(false);
          }}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="gallery-bulk-delete-title"
            className="w-full max-w-md rounded-3xl border border-line bg-paper p-6 shadow-2xl"
            onClick={(event) => event.stopPropagation()}
          >
            <h2 id="gallery-bulk-delete-title" className="font-serif text-2xl">
              Delete {selectedIds.size} image{selectedIds.size === 1 ? "" : "s"}?
            </h2>
            <p className="mt-2 text-sm text-ink-muted">
              This permanently removes the selected images from your gallery. This action can’t be
              undone.
            </p>
            <div className="mt-6 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setBulkConfirm(false)}
                className="rounded-xl border border-line px-4 py-2.5 text-sm hover:bg-paper-2 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => void deleteSelected()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-red-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50"
              >
                <IconTrash size={16} stroke={1.75} />
                {deleting ? "Deleting…" : "Delete"}
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}