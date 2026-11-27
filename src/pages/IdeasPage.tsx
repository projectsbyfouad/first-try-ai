import {
  IconFolderPlus,
  IconList,
  IconPhoto,
  IconPhotoPlus,
  IconPlus,
  IconRefresh,
  IconSparkles,
  IconX,
} from "@tabler/icons-react";
import { useMemo, useState } from "react";
import { ImageDetailModal } from "../components/ImageDetailModal";
import { ImageMasonry } from "../components/ImageMasonry";
import { ALL_IMAGES } from "../catalog/gallery";

type Collection = {
  id: string;
  title: string;
  description: string;
  prompts: string[];
  imageIds: string[];
};

// These banks provide deterministic local starter ideas. A real generator can
// replace them later without changing the collection and picker UI contracts.
const DINOSAUR_BANK = [
  "A triceratops grazing in a field",
  "A young velociraptor splashing through a creek",
  "A brachiosaurus reaching into a misty canopy",
  "Two stegosaurs crossing a sunlit floodplain",
  "A parasaurolophus calling at dawn",
  "An ankylosaurus resting beside river stones",
  "A pteranodon gliding over chalk cliffs",
  "A pack of gallimimus running through tall grass",
  "A spinosaurus hunting in brackish shallows",
  "A nest of hadrosaur eggs in ferns",
  "A carnotaurus standing in volcanic dust",
  "A diplodocus drinking from a quiet lake",
  "A microraptor perched on a fallen log",
  "A mammoth-sized titanosaur in monsoon rain",
  "A ceratosaurus watching fireflies at dusk",
  "A herd of iguanodon on a windswept ridge",
  "A baby sauropod hiding under its parent",
  "An allosaurus confronting a plated herbivore",
  "A dimetrodon basking on red rock",
  "A quetzalcoatlus lifting off from a beach",
  "A compsognathus darting through undergrowth",
  "A kentrosaurus in a fern forest",
  "A mosasaur breaking the ocean surface",
  "A dilophosaurus in morning fog",
];

const HARBOR_BANK = [
  "Fishing boats tied along a weathered pier",
  "A lighthouse cutting through sea fog",
  "Nets drying on wooden racks at low tide",
  "A cat sleeping on a coil of rope",
  "Gulls circling a returning trawler",
  "Lanterns glowing on a night market dock",
  "A child skipping stones at the harbor wall",
  "Rusted buoys stacked against a shed",
  "Morning steam rising off wet planks",
  "A red dory pulled onto black sand",
];

function pickTwenty(bank: string[], avoid: string[]) {
  // Prefer unseen prompts while still returning a complete 20-item list when
  // the source bank is too small to provide twenty unique choices.
  const unused = bank.filter((p) => !avoid.includes(p));
  const pool = unused.length >= 20 ? unused : [...unused, ...bank.filter((p) => avoid.includes(p))];
  return pool.slice(0, 20);
}

const SEED: Collection[] = [
  {
    id: "c1",
    title: "Dinosaurs",
    description: "Brief complete sentences, prehistoric animals in natural scenes.",
    prompts: pickTwenty(DINOSAUR_BANK, []),
    imageIds: ["g1", "g4", "g8"],
  },
  {
    id: "c2",
    title: "Harbor hours",
    description: "Quiet working waterfronts, dusk and fog.",
    prompts: pickTwenty(
      HARBOR_BANK.concat(
        Array.from({ length: 12 }, (_, i) => `A harbor vignette ${i + 1}, quiet and specific`)
      ),
      []
    ),
    imageIds: ["g2", "g3"],
  },
];

function bankFor(title: string, description: string) {
  // Use lightweight topic matching to give new collections relevant examples
  // without adding a provider request to this local starter-ideas feature.
  const hay = `${title} ${description}`.toLowerCase();
  if (hay.includes("dino")) return DINOSAUR_BANK;
  if (hay.includes("harbor") || hay.includes("boat")) return HARBOR_BANK;
  return [...DINOSAUR_BANK, ...HARBOR_BANK];
}

function uid() {
  return Math.random().toString(36).slice(2, 9);
}

export function IdeasPage() {
  // Collection, prompt, and image assignments are local page state; selected
  // image IDs are kept in Sets so repeated toggles stay unique and inexpensive.
  const [collections, setCollections] = useState<Collection[]>(SEED);
  const [activeId, setActiveId] = useState(SEED[0].id);
  const [tab, setTab] = useState<"prompts" | "images">("prompts");
  const [creating, setCreating] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [busy, setBusy] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [alsoTo, setAlsoTo] = useState<Set<string>>(new Set());
  const [detailId, setDetailId] = useState<string | null>(null);

  const active = collections.find((c) => c.id === activeId) ?? collections[0];
  const activeImages = useMemo(
    () => ALL_IMAGES.filter((img) => active?.imageIds.includes(img.id)),
    [active]
  );
  const detail = ALL_IMAGES.find((img) => img.id === detailId) ?? null;

  function collectionCaption(imageId: string) {
    // Show the image's full collection membership in both the collection view
    // and picker so users can add it elsewhere without losing its context.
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

  function generateList(title: string, description: string, avoid: string[]) {
    // Mix topic-specific starters with title-derived fallbacks, then exclude
    // existing prompts to make regeneration feel distinct.
    const bank = bankFor(title, description);
    const extra = Array.from({ length: 20 }, (_, i) => {
      const subject = title.trim() || "scene";
      return `A ${subject.toLowerCase()} study ${i + 1}, seen in natural light`;
    });
    return pickTwenty([...bank, ...extra], avoid);
  }

  function createCollection() {
    // Simulate the asynchronous generation step so loading UI and interaction
    // timing match the provider-backed behavior this page is designed for.
    const title = newTitle.trim();
    if (!title) return;
    setBusy(true);
    window.setTimeout(() => {
      const col: Collection = {
        id: uid(),
        title,
        description: newDesc.trim(),
        prompts: generateList(title, newDesc, []),
        imageIds: [],
      };
      setCollections((prev) => [col, ...prev]);
      setActiveId(col.id);
      setTab("prompts");
      setCreating(false);
      setNewTitle("");
      setNewDesc("");
      setBusy(false);
    }, 450);
  }

  function regenerate() {
    // Pass the current prompts as exclusions so the next list does not simply
    // repeat the collection's existing suggestions.
    if (!active) return;
    setBusy(true);
    window.setTimeout(() => {
      const next = generateList(active.title, active.description, active.prompts);
      setCollections((prev) =>
        prev.map((c) => (c.id === active.id ? { ...c, prompts: next } : c))
      );
      setBusy(false);
    }, 450);
  }

  function togglePick(id: string) {
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function applyPicker() {
    // Apply selected images to the current collection and any optional targets
    // in one state update, avoiding duplicate IDs in each collection.
    if (!active || picked.size === 0) return;
    const ids = [...picked];
    const targets = new Set([active.id, ...alsoTo]);
    setCollections((prev) =>
      prev.map((c) => {
        if (!targets.has(c.id)) return c;
        const merged = [...c.imageIds];
        for (const id of ids) if (!merged.includes(id)) merged.push(id);
        return { ...c, imageIds: merged };
      })
    );
    setPickerOpen(false);
    setPicked(new Set());
    setAlsoTo(new Set());
    setTab("images");
  }

  return (
    <div className="flex min-h-0 flex-1">
      <aside className="hidden w-[260px] shrink-0 flex-col border-r border-line bg-raised/40 lg:flex">
        <div className="p-3">
          <button
            onClick={() => setCreating(true)}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-indigo px-3 py-2 text-sm font-medium text-white hover:bg-indigo-deep"
          >
            <IconFolderPlus size={16} stroke={1.75} />
            New collection
          </button>
        </div>
        <div className="px-3 pb-2 text-[11px] uppercase tracking-[0.14em] text-ink-muted">
          Topics
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
          {collections.map((c) => (
            <button
              key={c.id}
              onClick={() => {
                setActiveId(c.id);
                setTab("prompts");
              }}
              className={`mb-0.5 w-full rounded-xl px-3 py-2.5 text-left ${
                c.id === active?.id ? "bg-ink text-paper" : "hover:bg-paper-2"
              }`}
            >
              <div className="truncate text-[13px] font-medium">{c.title}</div>
              <div className={`text-[11px] ${c.id === active?.id ? "text-paper/60" : "text-ink-muted"}`}>
                {c.prompts.length} prompts · {c.imageIds.length} images
              </div>
            </button>
          ))}
        </div>
      </aside>

      <main className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <div className="min-w-0">
            <h1 className="truncate font-serif text-2xl">{active?.title ?? "Ideas"}</h1>
            <p className="truncate text-[12px] text-ink-muted">
              {active?.description || "Title goes to the LLM · description is optional context"}
            </p>
          </div>
          <button
            onClick={() => setCreating(true)}
            className="inline-flex items-center gap-1 rounded-lg border border-line px-3 py-1.5 text-xs lg:hidden"
          >
            <IconPlus size={14} stroke={1.75} />
            New
          </button>
        </div>

        <div className="flex gap-1 border-b border-line px-4 pt-3">
          {(["prompts", "images"] as const).map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm capitalize ${
                tab === t ? "bg-ink text-paper" : "text-ink-muted"
              }`}
            >
              {t === "prompts" ? <IconList size={14} stroke={1.75} /> : <IconPhoto size={14} stroke={1.75} />}
              {t}
            </button>
          ))}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto">
          {tab === "prompts" && active && (
            <div className="mx-auto w-full max-w-[1000px] px-4 py-6">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm text-ink-muted">
                  20 starter prompts · regenerate sends the current list so new ones stay distinct
                </p>
                <button
                  onClick={regenerate}
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 rounded-full border border-line px-4 py-2 text-sm hover:bg-raised disabled:opacity-40"
                >
                  <IconRefresh size={16} stroke={1.75} />
                  {busy ? "Generating…" : "Regenerate"}
                </button>
              </div>
              <ol className="space-y-2">
                {active.prompts.map((p, i) => (
                  <li
                    key={`${p}-${i}`}
                    className="flex gap-3 rounded-2xl border border-line bg-raised px-4 py-3"
                  >
                    <span className="w-6 shrink-0 text-[11px] text-ink-muted">{i + 1}</span>
                    <span className="text-sm">{p}</span>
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
                  className="inline-flex items-center gap-1.5 rounded-full bg-indigo px-4 py-2 text-sm text-white hover:bg-indigo-deep"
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
                    className="mt-4 inline-flex items-center gap-1.5 rounded-full bg-indigo px-4 py-2 text-sm text-white hover:bg-indigo-deep"
                  >
                    <IconPhotoPlus size={16} stroke={1.75} />
                    Browse generated images
                  </button>
                </div>
              ) : (
                <ImageMasonry
                  images={activeImages}
                  onSelect={setDetailId}
                  captionForImage={(image) => collectionCaption(image.id)}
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
              <button type="button" onClick={() => setCreating(false)} className="rounded-full px-4 py-2 text-sm">
                Cancel
              </button>
              <button
                disabled={!newTitle.trim() || busy}
                className="inline-flex items-center gap-1.5 rounded-full bg-indigo px-4 py-2 text-sm text-white disabled:opacity-40"
              >
                <IconSparkles size={16} stroke={1.75} />
                {busy ? "Generating 20…" : "Generate 20 prompts"}
              </button>
            </div>
          </form>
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
              className="text-ink-muted"
              aria-label="Close image picker"
              title="Close image picker"
            >
              <IconX size={18} stroke={1.75} />
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            <ImageMasonry
              images={ALL_IMAGES}
              selectable
              selectedIds={picked}
              onSelect={togglePick}
              captionForImage={(image) => collectionCaption(image.id)}
            />
          </div>
          <div className="border-t border-line px-4 py-3">
            <p className="text-[11px] uppercase tracking-[0.14em] text-ink-muted">
              Also add to other collections
            </p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {collections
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
                        on ? "bg-ink text-paper" : "border border-line"
                      }`}
                    >
                      {c.title}
                    </button>
                  );
                })}
            </div>
            <button
              onClick={applyPicker}
              disabled={picked.size === 0}
              className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-indigo px-4 py-2 text-sm text-white disabled:opacity-40"
            >
              Add to {active.title}
              {alsoTo.size ? ` + ${alsoTo.size} more` : ""}
            </button>
          </div>
        </div>
      )}

      {detail && <ImageDetailModal image={detail} onClose={() => setDetailId(null)} />}
    </div>
  );
}
