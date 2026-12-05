import {
  IconCheck,
  IconCopy,
  IconFolderPlus,
  IconList,
  IconLoader2,
  IconPencil,
  IconPhoto,
  IconPhotoPlus,
  IconPlus,
  IconRefresh,
  IconSparkles,
  IconTrash,
  IconX,
} from "@tabler/icons-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { ImageDetailModal } from "../components/ImageDetailModal";
import { ImageMasonry } from "../components/ImageMasonry";
import type { GalleryImage } from "../catalog/gallery";
import { useTabParam } from "../hooks/useTabParam";

type Collection = {
  id: string;
  title: string;
  description: string;
  prompts: string[];
  imageIds: string[];
};

/** Browser key for the last topic the user opened on the Ideas page. */
const ACTIVE_COLLECTION_STORAGE_KEY = "ideas:activeCollectionId";

function readStoredActiveCollectionId(): string {
  try {
    return window.localStorage.getItem(ACTIVE_COLLECTION_STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

function writeStoredActiveCollectionId(id: string) {
  try {
    if (id) window.localStorage.setItem(ACTIVE_COLLECTION_STORAGE_KEY, id);
    else window.localStorage.removeItem(ACTIVE_COLLECTION_STORAGE_KEY);
  } catch {
    // Ignore storage quota or privacy-mode errors; in-memory selection still works.
  }
}

/** Case-insensitive A–Z order for topic titles in the sidebar and pickers. */
function sortCollectionsByTitle(collections: Collection[]): Collection[] {
  return [...collections].sort((a, b) =>
    a.title.localeCompare(b.title, undefined, { sensitivity: "base" })
  );
}

function pickDefaultActiveId(collections: Collection[], preferredId: string): string {
  if (preferredId && collections.some((c) => c.id === preferredId)) return preferredId;
  return sortCollectionsByTitle(collections)[0]?.id ?? "";
}

export function IdeasPage() {
  // Collection, prompt, and image assignments are local page state; selected
  // image IDs are kept in Sets so repeated toggles stay unique and inexpensive.
  const [collections, setCollections] = useState<Collection[]>([]);
  const [activeId, setActiveId] = useState<string>(() => readStoredActiveCollectionId());
  // Prompts vs Images lives in `?tab=` so a refresh restores the open panel.
  const [tab, setTab] = useTabParam(["prompts", "images"], "prompts");
  const [creating, setCreating] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState("");
  const [editDesc, setEditDesc] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  // False when the gallery request stopped early, so unchecking cannot delete
  // memberships for images that were never shown in the picker.
  const [imagesComplete, setImagesComplete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [alsoTo, setAlsoTo] = useState<Set<string>>(new Set());
  const [detailId, setDetailId] = useState<string | null>(null);
  const [allImages, setAllImages] = useState<GalleryImage[]>([]);
  // Track which prompt row just succeeded so the copy button can show brief feedback.
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);

  useEffect(() => {
    // Load persisted collections on mount so navigating away and returning
    // restores previously generated idea lists and image assignments.
    let cancelled = false;
    fetch("/api/collections")
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error("Could not load collections"))))
      .then((data) => {
        if (cancelled || !Array.isArray(data.collections)) return;
        setCollections((prev) => {
          if (prev.length === 0) return data.collections;
          const byId = new Map(data.collections.map((collection: Collection) => [collection.id, collection]));
          for (const collection of prev) byId.set(collection.id, collection);
          return [...byId.values()];
        });
        setActiveId((prev) =>
          pickDefaultActiveId(data.collections as Collection[], prev || readStoredActiveCollectionId())
        );
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Could not load collections");
        }
      });
    // The list endpoint caps each response at 50. Walk the cursor until a short
    // page so the picker can show every generated image, not only the newest 50.
    void (async () => {
      const images: GalleryImage[] = [];
      let before: string | null = null;
      let beforeId: string | null = null;
      try {
        for (;;) {
          const params = new URLSearchParams({ limit: "50" });
          if (before && beforeId) {
            params.set("before", before);
            params.set("beforeId", beforeId);
          }
          const res = await fetch(`/api/images?${params}`);
          if (!res.ok) throw new Error("Could not load images");
          const data = await res.json();
          if (cancelled || !Array.isArray(data.images)) return;
          const page = data.images as Array<GalleryImage & { generatedAt: string }>;
          images.push(
            ...page.map((image) => ({
              ...image,
              prompt: image.prompt ?? "",
              generatedAt: new Date(image.generatedAt),
            }))
          );
          if (page.length < 50) break;
          const oldest = page[page.length - 1];
          if (!oldest?.id || String(oldest.generatedAt) === before) break;
          before = String(oldest.generatedAt);
          beforeId = oldest.id;
        }
        if (cancelled) return;
        setAllImages(images);
        setImagesComplete(true);
      } catch {
        if (cancelled) return;
        if (images.length) setAllImages(images);
        setImagesComplete(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    writeStoredActiveCollectionId(activeId);
  }, [activeId]);

  const sortedCollections = useMemo(
    () => sortCollectionsByTitle(collections),
    [collections]
  );

  const active =
    collections.find((c) => c.id === activeId) ?? sortedCollections[0];
  const activeImages = useMemo(
    () => allImages.filter((img) => active?.imageIds.includes(img.id)),
    [active, allImages]
  );
  const detail = allImages.find((img) => img.id === detailId) ?? null;

  function collectionCaption(imageId: string) {
    // Show the image's full collection membership in the picker so users can
    // add it elsewhere without losing its context.
    const titles = collections
      .filter((collection) => collection.imageIds.includes(imageId))
      .map((collection) => collection.title);
    return titles.length ? `In collections: ${titles.join(", ")}` : "Not in a collection yet";
  }

  function openImagePicker() {
    // Start with this collection's current assignments selected, while keeping
    // optional destination collections clear for an intentional multi-add.
    setPicked(new Set(active?.imageIds ?? []));
    setAlsoTo(new Set());
    setPickerOpen(true);
  }

  async function copyPrompt(prompt: string, index: number) {
    // Copy the prompt text to the clipboard and briefly swap the icon to a check.
    if (!navigator.clipboard?.writeText) return;
    try {
      await navigator.clipboard.writeText(prompt);
      setCopiedIndex(index);
      window.setTimeout(() => {
        setCopiedIndex((prev) => (prev === index ? null : prev));
      }, 1500);
    } catch {
      // Ignore clipboard permission errors when the browser blocks programmatic copy.
    }
  }

  async function fetchPrompts(title: string, description: string, avoid: string[]) {
    // Request topic-specific prompts from the server's text model, passing any
    // existing prompts in `avoid` so regeneration produces distinct ideas.
    const response = await fetch("/api/ideas/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title, description, avoid }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !Array.isArray(data.prompts)) {
      throw new Error(data.error || "Could not generate ideas");
    }
    return data.prompts as string[];
  }

  function openEditModal() {
    if (!active) return;
    setEditTitle(active.title);
    setEditDesc(active.description);
    setError(null);
    setEditing(true);
  }

  async function saveCollectionEdit() {
    // Persist title and description changes for the active collection without
    // regenerating its prompts.
    const title = editTitle.trim();
    if (!active || !title || busyRef.current) return;
    const description = editDesc.trim();
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/collections/${active.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title, description }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.error || "Could not update collection");
      }
      setCollections((prev) =>
        prev.map((c) => (c.id === active.id ? { ...c, title: data.title ?? title, description: data.description ?? description } : c))
      );
      setEditing(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update collection");
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function deleteActiveCollection() {
    // Remove the active collection and select the next available one.
    if (!active || busyRef.current) return;
    const targetId = active.id;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/collections/${targetId}`, {
        method: "DELETE",
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error || "Could not delete collection");
      }
      let nextActiveId = "";
      setCollections((prev) => {
        const remaining = prev.filter((c) => c.id !== targetId);
        nextActiveId = pickDefaultActiveId(remaining, activeId === targetId ? "" : activeId);
        return remaining;
      });
      setActiveId(nextActiveId);
      setConfirmDelete(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete collection");
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function createCollection() {
    // Generate the initial 20 prompts from the LLM before adding the collection
    // so failed requests keep the modal open with the user's input intact.
    const title = newTitle.trim();
    if (!title || busyRef.current) return;
    const description = newDesc.trim();
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const prompts = await fetchPrompts(title, description, []);
      const saveResponse = await fetch("/api/collections", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title, description, prompts }),
      });
      const saved = await saveResponse.json().catch(() => ({}));
      if (!saveResponse.ok || !saved.id) {
        throw new Error(saved.error || "Could not save collection");
      }
      const col: Collection = {
        id: saved.id,
        title: saved.title,
        description: saved.description ?? "",
        prompts: saved.prompts ?? prompts,
        imageIds: saved.imageIds ?? [],
      };
      setCollections((prev) => [col, ...prev]);
      setActiveId(col.id);
      setTab("prompts");
      setCreating(false);
      setNewTitle("");
      setNewDesc("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not generate ideas");
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function regenerate() {
    // Pass the current prompts as exclusions so the LLM returns a fresh set
    // rather than repeating the collection's existing suggestions.
    if (!active || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const next = await fetchPrompts(active.title, active.description, active.prompts);
      const saveResponse = await fetch(`/api/collections/${active.id}/prompts`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompts: next }),
      });
      const saved = await saveResponse.json().catch(() => ({}));
      if (!saveResponse.ok) {
        throw new Error(saved.error || "Could not save regenerated prompts");
      }
      setCollections((prev) =>
        prev.map((c) => (c.id === active.id ? { ...c, prompts: saved.prompts ?? next } : c))
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not regenerate ideas");
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  function togglePick(id: string) {
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function applyPicker() {
    // Apply selected images to the current collection and any optional targets
    // in one state update, avoiding duplicate IDs in each collection.
    if (!active || busyRef.current) return;
    if (picked.size === 0 && (!imagesComplete || active.imageIds.length === 0)) return;
    const ids = [...picked];
    const syncing = imagesComplete;
    busyRef.current = true;
    setError(null);
    try {
      const response = await fetch("/api/collections/images", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          collectionIds: [...alsoTo],
          imageIds: ids,
          // Only replace membership once every gallery image was loaded.
          // Otherwise an unchecked id might be an image we never displayed.
          ...(syncing ? { syncCollectionId: active.id } : { collectionIds: [active.id, ...alsoTo] }),
        }),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error || "Could not save collection images");
      }
      setCollections((prev) =>
        prev.map((c) => {
          if (c.id === active.id && syncing) return { ...c, imageIds: ids };
          if (c.id !== active.id && !alsoTo.has(c.id)) return c;
          const merged = [...c.imageIds];
          for (const id of ids) if (!merged.includes(id)) merged.push(id);
          return { ...c, imageIds: merged };
        })
      );
      setPickerOpen(false);
      setPicked(new Set());
      setAlsoTo(new Set());
      setTab("images");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save collection images");
    } finally {
      busyRef.current = false;
    }
  }

  return (
    <div className="flex min-h-0 flex-1">
      <aside className="hidden w-[260px] shrink-0 flex-col border-r border-line bg-raised/40 lg:flex">
        <div className="p-3">
          <button
            onClick={() => setCreating(true)}
            className="btn-primary inline-flex w-full items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-sm"
          >
            <IconFolderPlus size={16} stroke={1.75} />
            New collection
          </button>
        </div>
        <div className="px-3 pb-2 text-[11px] uppercase tracking-[0.14em] text-ink-muted">
          Topics
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
          {sortedCollections.map((c) => (
            <button
              key={c.id}
              onClick={() => {
                setActiveId(c.id);
                setTab("prompts");
              }}
              className={`mb-0.5 w-full rounded-xl px-3 py-2.5 text-left ${
                c.id === active?.id ? "bg-ink text-on-ink" : "hover:bg-paper-2"
              }`}
            >
              <div className="truncate text-[13px] font-medium">{c.title}</div>
              <div className={`text-[11px] ${c.id === active?.id ? "text-on-ink/60" : "text-ink-muted"}`}>
                {c.prompts.length} prompts · {c.imageIds.length} images
              </div>
            </button>
          ))}
        </div>
      </aside>

      <main className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
          <div className="min-w-0">
            <h1 className="truncate font-serif text-2xl">{active?.title ?? "Ideas"}</h1>
            <p className="truncate text-[12px] text-ink-muted">
              {active?.description || "Title goes to the LLM · description is optional context"}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {active && (
              <>
                <button
                  type="button"
                  onClick={openEditModal}
                  aria-label="Edit collection"
                  title="Rename or edit description"
                  className="inline-flex items-center gap-1 rounded-lg border border-line px-2.5 py-1.5 text-xs hover:bg-paper-2"
                >
                  <IconPencil size={14} stroke={1.75} />
                  <span className="hidden sm:inline">Edit</span>
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  aria-label="Delete collection"
                  title="Delete collection"
                  className="inline-flex items-center gap-1 rounded-lg border border-line px-2.5 py-1.5 text-xs text-danger hover:bg-danger/10"
                >
                  <IconTrash size={14} stroke={1.75} />
                  <span className="hidden sm:inline">Delete</span>
                </button>
              </>
            )}
            <button
              onClick={() => setCreating(true)}
              className="inline-flex items-center gap-1 rounded-lg border border-line px-3 py-1.5 text-xs hover:bg-paper-2 lg:hidden"
            >
              <IconPlus size={14} stroke={1.75} />
              New
            </button>
          </div>
        </div>

        <div className="flex gap-1 border-b border-line px-4 pt-3">
          {(["prompts", "images"] as const).map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm capitalize ${
                tab === t ? "bg-ink text-on-ink" : "text-ink-muted hover:bg-paper-2 hover:text-ink"
              }`}
            >
              {t === "prompts" ? <IconList size={14} stroke={1.75} /> : <IconPhoto size={14} stroke={1.75} />}
              {t}
            </button>
          ))}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto">
          {error && (
            <div className="mx-auto mt-4 w-full max-w-[1000px] px-4">
              <div className="rounded-xl border border-danger/40 bg-danger/10 px-4 py-2.5 text-sm text-danger">
                {error}
              </div>
            </div>
          )}
          {tab === "prompts" && active && (
            <div className="mx-auto w-full max-w-[1000px] px-4 py-6">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm text-ink-muted">
                  20 starter prompts · regenerate sends the current list so new ones stay distinct
                </p>
                <button
                  onClick={regenerate}
                  disabled={busy}
                  aria-busy={busy}
                  className="inline-flex items-center gap-1.5 rounded-full border border-line px-4 py-2 text-sm hover:bg-paper-2 disabled:opacity-50"
                >
                  <IconRefresh size={16} stroke={1.75} className={busy ? "animate-spin" : undefined} />
                  {busy ? "Generating…" : "Regenerate"}
                </button>
              </div>
              <ol className="space-y-2">
                {active.prompts.map((p, i) => (
                  <li
                    key={`${p}-${i}`}
                    className="flex items-center gap-3 rounded-2xl border border-line bg-raised px-4 py-3"
                  >
                    <span className="w-6 shrink-0 text-center text-[11px] text-ink-muted">{i + 1}</span>
                    <span className="min-w-0 flex-1 text-sm">{p}</span>
                    <button
                      type="button"
                      onClick={() => copyPrompt(p, i)}
                      aria-label={copiedIndex === i ? "Copied prompt" : "Copy prompt"}
                      title={copiedIndex === i ? "Copied" : "Copy prompt"}
                      className="shrink-0 rounded-lg p-1.5 text-ink-muted hover:bg-paper hover:text-ink"
                    >
                      {copiedIndex === i ? (
                        <IconCheck size={16} stroke={1.75} />
                      ) : (
                        <IconCopy size={16} stroke={1.75} />
                      )}
                    </button>
                  </li>
                ))}
              </ol>
            </div>
          )}

          {tab === "images" && (
            <div>
              <div className="flex items-center justify-between px-4 py-3">
                <p className="text-sm text-ink-muted">
                  Browse all generated images and add selected images to this collection. You can
                  optionally add them to other collections too.
                </p>
                <button
                  onClick={openImagePicker}
                  className="btn-primary inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-sm"
                  title="Browse generated images and add selected images to this collection"
                >
                  <IconPhotoPlus size={16} stroke={1.75} />
                  Add images
                </button>
              </div>
              {activeImages.length === 0 ? (
                <div className="px-4 py-16 text-center">
                  <p className="text-sm text-ink-muted">
                    This collection has no images yet. Browse generated images and select the ones
                    you want to add.
                  </p>
                  <button
                    onClick={openImagePicker}
                    className="btn-primary mt-4 inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-sm"
                  >
                    <IconPhotoPlus size={16} stroke={1.75} />
                    Browse generated images
                  </button>
                </div>
              ) : (
                <ImageMasonry
                  images={activeImages}
                  onSelect={setDetailId}
                  maxColumns={5}
                />
              )}
            </div>
          )}
        </div>
      </main>

      {/* Keep collection creation in an app-styled form rather than using a
          browser prompt, so title and optional context can be explained. */}
      {creating && (
        <div className="fixed inset-0 z-20 flex items-center justify-center bg-ink/40 p-4" onClick={() => setCreating(false)}>
          <form
            className="w-full max-w-md rounded-3xl border border-line bg-paper p-5"
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              createCollection();
            }}
          >
            <h2 className="font-serif text-2xl">New collection</h2>
            <p className="mt-1 text-sm text-ink-muted">
              Title is required and is sent to the LLM. Description is optional extra context.
            </p>
            <label className="mt-4 block text-[11px] uppercase tracking-[0.14em] text-ink-muted">
              Title
              <input
                required
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="Dinosaurs"
                className="mt-1 w-full rounded-xl border border-line bg-raised px-3 py-2 text-sm text-ink outline-none focus:border-indigo"
              />
            </label>
            <label className="mt-3 block text-[11px] uppercase tracking-[0.14em] text-ink-muted">
              Description <span className="normal-case tracking-normal">(optional)</span>
              <textarea
                value={newDesc}
                onChange={(e) => setNewDesc(e.target.value)}
                rows={3}
                placeholder="Brief complete sentences, natural habitats, no humans"
                className="mt-1 w-full rounded-xl border border-line bg-raised px-3 py-2 text-sm text-ink outline-none focus:border-indigo"
              />
            </label>
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={() => setCreating(false)} className="rounded-full px-4 py-2 text-sm hover:bg-paper-2">
                Cancel
              </button>
              <button
                disabled={!newTitle.trim() || busy}
                aria-busy={busy}
                className="btn-primary inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-sm disabled:opacity-40"
              >
                {busy ? (
                  <IconLoader2 size={16} stroke={1.75} className="animate-spin" />
                ) : (
                  <IconSparkles size={16} stroke={1.75} />
                )}
                {busy ? "Generating 20…" : "Generate 20 prompts"}
              </button>
            </div>
          </form>
        </div>
      )}

      {editing && active && (
        <div className="fixed inset-0 z-20 flex items-center justify-center bg-ink/40 p-4" onClick={() => setEditing(false)}>
          <form
            className="w-full max-w-md rounded-3xl border border-line bg-paper p-5"
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              saveCollectionEdit();
            }}
          >
            <h2 className="font-serif text-2xl">Edit collection</h2>
            <p className="mt-1 text-sm text-ink-muted">
              Update the title or description for this idea page.
            </p>
            <label className="mt-4 block text-[11px] uppercase tracking-[0.14em] text-ink-muted">
              Title
              <input
                required
                value={editTitle}
                onChange={(e) => setEditTitle(e.target.value)}
                className="mt-1 w-full rounded-xl border border-line bg-raised px-3 py-2 text-sm text-ink outline-none focus:border-indigo"
              />
            </label>
            <label className="mt-3 block text-[11px] uppercase tracking-[0.14em] text-ink-muted">
              Description <span className="normal-case tracking-normal">(optional)</span>
              <textarea
                value={editDesc}
                onChange={(e) => setEditDesc(e.target.value)}
                rows={3}
                className="mt-1 w-full rounded-xl border border-line bg-raised px-3 py-2 text-sm text-ink outline-none focus:border-indigo"
              />
            </label>
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={() => setEditing(false)} className="rounded-full px-4 py-2 text-sm hover:bg-paper-2">
                Cancel
              </button>
              <button
                disabled={!editTitle.trim() || busy}
                aria-busy={busy}
                className="btn-primary inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-sm disabled:opacity-40"
              >
                {busy && <IconLoader2 size={16} stroke={1.75} className="animate-spin" />}
                {busy ? "Saving…" : "Save changes"}
              </button>
            </div>
          </form>
        </div>
      )}

      {confirmDelete && active && (
        <div className="fixed inset-0 z-20 flex items-center justify-center bg-ink/40 p-4" onClick={() => setConfirmDelete(false)}>
          <div
            className="w-full max-w-sm rounded-3xl border border-line bg-paper p-5"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 className="font-serif text-2xl">Delete collection?</h2>
            <p className="mt-2 text-sm text-ink-muted">
              This will permanently remove <span className="font-medium text-ink">{active.title}</span> and its
              generated prompts. Gallery images will not be deleted.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                className="rounded-full px-4 py-2 text-sm hover:bg-paper-2"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                aria-busy={busy}
                onClick={deleteActiveCollection}
                className="inline-flex items-center gap-1.5 rounded-full bg-danger px-4 py-2 text-sm text-white hover:bg-danger/90 disabled:opacity-40"
              >
                {busy ? (
                  <IconLoader2 size={15} stroke={1.75} className="animate-spin" />
                ) : (
                  <IconTrash size={15} stroke={1.75} />
                )}
                {busy ? "Deleting…" : "Delete"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* The full-screen picker gives the masonry grid room while the footer
          keeps multi-collection assignment actions available. */}
      {pickerOpen && active && (
        <div className="fixed inset-0 z-20 flex flex-col bg-paper">
          <div className="flex items-center justify-between border-b border-line px-4 py-3">
            <div>
              <h2 className="font-serif text-2xl">Add images</h2>
              <p className="text-[12px] text-ink-muted">
                Select from all generations · {picked.size} selected
              </p>
            </div>
            <button
              onClick={() => setPickerOpen(false)}
              className="rounded-lg p-1.5 text-ink-muted hover:bg-paper-2 hover:text-ink"
              aria-label="Close image picker"
              title="Close image picker"
            >
              <IconX size={18} stroke={1.75} />
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            <ImageMasonry
              images={allImages}
              selectable
              selectedIds={picked}
              onSelect={togglePick}
              captionForImage={(image) => collectionCaption(image.id)}
              maxColumns={5}
            />
          </div>
          <div className="border-t border-line px-4 py-3">
            <p className="text-[11px] uppercase tracking-[0.14em] text-ink-muted">
              Also add to other collections
            </p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {sortedCollections
                .filter((c) => c.id !== active.id)
                .map((c) => {
                  const on = alsoTo.has(c.id);
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() =>
                        setAlsoTo((prev) => {
                          const next = new Set(prev);
                          if (next.has(c.id)) next.delete(c.id);
                          else next.add(c.id);
                          return next;
                        })
                      }
                      className={`rounded-full px-3 py-1 text-xs ${
                        on ? "bg-ink text-on-ink hover:opacity-90" : "border border-line hover:bg-paper-2"
                      }`}
                    >
                      {c.title}
                    </button>
                  );
                })}
            </div>
            <button
              onClick={applyPicker}
              disabled={picked.size === 0 && (!imagesComplete || active.imageIds.length === 0)}
              className="btn-primary mt-3 inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-sm disabled:opacity-40"
            >
              {imagesComplete ? "Save to" : "Add to"} {active.title}
              {alsoTo.size ? ` + ${alsoTo.size} more` : ""}
            </button>
          </div>
        </div>
      )}

      {detail && <ImageDetailModal image={detail} onClose={() => setDetailId(null)} />}
    </div>
  );
}
