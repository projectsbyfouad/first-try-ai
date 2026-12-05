import {
  IconCpu,
  IconDownload,
  IconLoader2,
  IconPlayerPlay,
  IconRefresh,
  IconSquare,
  IconSquareCheckFilled,
  IconTrash,
  IconWand,
  IconX,
} from "@tabler/icons-react";
import { useEffect, useRef, useState } from "react";
import { deleteGalleryImages, imageIdFromUrl } from "../catalog/deleteImages";
import { downloadImage } from "../catalog/downloadImage";
import { ConfirmDeleteModal } from "../components/ConfirmDeleteModal";
import { useConfig } from "../config";
import { DEFAULT_MODEL_IDS, MODELS } from "../catalog/models";
import {
  MASONRY_COLUMN_SPECS,
  MasonryColumnLayout,
} from "../components/MasonryColumnLayout";

type ImageResult = {
  id: string;
  modelId: string;
  url: string;
  generatedAt: string;
};

type Batch = {
  id: string;
  prompt: string;
  images: ImageResult[];
  lastGeneratedAt: number;
};

type OptimizedPreview = {
  original: string;
  value: string;
};
type RetryRequest =
  | { kind: "optimize"; prompt: string }
  | { kind: "generate"; prompt: string; batchId?: string };

function modelLabel(id: string) {
  // Resolve IDs through the shared catalog so labels stay consistent with the
  // model picker even when a batch contains a legacy model ID.
  return MODELS.find((m) => m.id === id)?.name ?? id;
}

function mergeExpertBatches(current: Batch[], incoming: Batch[]) {
  // Incoming is the server list. Current wins when it is newer so a generation
  // that completed during the initial fetch is not replaced by the older list.
  const byId = new Map<string, Batch>();
  for (const batch of incoming) byId.set(batch.id, batch);
  for (const batch of current) {
    const loaded = byId.get(batch.id);
    if (!loaded || batch.lastGeneratedAt >= loaded.lastGeneratedAt) byId.set(batch.id, batch);
  }
  return [...byId.values()];
}

function formatStamp(value?: string | number) {
  const date = value ? new Date(value) : new Date();
  return date.toLocaleString(undefined, {
    hour: "numeric",
    minute: "2-digit",
    month: "short",
    day: "numeric",
  });
}

export function ExpertPage() {
  const { models } = useConfig();
  const [prompt, setPrompt] = useState("");
  // Maps the UI's aspect ratio selector (1:1, 2:3, 3:2) to the server's Orientation values.
  const [orientation, setOrientation] = useState<"square" | "portrait" | "landscape">("square");
  const [selected, setSelected] = useState<string[]>([...DEFAULT_MODEL_IDS]);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [optimizing, setOptimizing] = useState(false);
  const [optimizedPreview, setOptimizedPreview] = useState<OptimizedPreview | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [operationError, setOperationError] = useState("");
  const [retryRequest, setRetryRequest] = useState<RetryRequest | null>(null);
  const [modelsOpen, setModelsOpen] = useState(false);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [deletingImageId, setDeletingImageId] = useState<string | null>(null);
  /** Tracks the generated image ID awaiting UI delete confirmation. */
  const [pendingDeleteImageId, setPendingDeleteImageId] = useState<string | null>(null);
  const [imageDeleteError, setImageDeleteError] = useState("");
  // Set synchronously so a second click cannot start another provider run
  // before React re-renders the disabled button.
  const operationLockRef = useRef(false);

  useEffect(() => {
    if (!lightboxUrl) return;
    // Allow dismissing the full-screen image preview with Escape.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setLightboxUrl(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [lightboxUrl]);

  useEffect(() => {
    // Load persisted expert batches from the server so prompt history and
    // generated images survive page reloads and redeploys.
    let cancelled = false;
    fetch("/api/expert/batches")
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error("Failed to load batches"))))
      .then((data) => {
        if (cancelled || !Array.isArray(data.batches)) return;
        const loaded: Batch[] = data.batches.map((b: Batch) => ({
          ...b,
          images: (b.images ?? []).map((img) => ({
            ...img,
            generatedAt: formatStamp(img.generatedAt),
          })),
        }));
        // Keep a batch created while this request was in flight. A stale list
        // response must not wipe images that just finished generating.
        setBatches((current) => mergeExpertBatches(current, loaded));
      })
      .catch(() => {
        // Ignore initial load errors so the user can still compose new prompts.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    // The server can disable models when a provider key is missing. Preserve
    // still-valid selections and choose sensible defaults if none remain.
    const available = new Set<string>(models.map((m) => m.id));
    setSelected((prev) => {
      const keep = prev.filter((id) => available.has(id));
      if (keep.length) return keep;
      const preferred = DEFAULT_MODEL_IDS.filter((id) => available.has(id));
      return preferred.length ? preferred : models.slice(0, 2).map((m) => m.id);
    });
  }, [models]);

  function toggleModel(id: string) {
    // Cap a run at four models to match the API contract and avoid dispatching
    // more provider requests than the UI can compare in one batch.
    setSelected((prev) => {
      if (prev.includes(id)) return prev.filter((m) => m !== id);
      if (prev.length >= 4) return prev;
      return [...prev, id];
    });
  }

  function optimizePrompt() {
    runOptimization(prompt.trim());
  }

  async function runOptimization(raw: string) {
    // Call the server prompt-optimization endpoint so expert mode uses the real
    // text model rather than a static placeholder suffix. Keep the result
    // separate until the user explicitly applies or rejects it.
    if (!raw || operationLockRef.current) return;
    operationLockRef.current = true;
    setOptimizing(true);
    setOperationError("");
    setRetryRequest(null);
    try {
      const response = await fetch("/api/prompts/optimize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          idea: raw,
          orientation,
          answers: [],
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || "Could not optimize this prompt.");
      }
      setOptimizedPreview({
        original: raw,
        value: data.prompt,
      });
    } catch (error) {
      setOperationError(error instanceof Error ? error.message : "Could not optimize this prompt.");
      setRetryRequest({ kind: "optimize", prompt: raw });
    } finally {
      // Always release the pending state even when the optimization request fails.
      operationLockRef.current = false;
      setOptimizing(false);
    }
  }

  async function generate(fromPrompt?: string, existingBatchId?: string) {
    // Reuse a batch for the same prompt (or an explicit retry) so repeated
    // runs remain grouped together and the changed batch can move to the top.
    // Leave the composer untouched: the created batch also displays a labeled
    // copy of this submitted prompt as part of its own history.
    const text = (fromPrompt ?? prompt).trim();
    if (!text || selected.length === 0 || operationLockRef.current) return;
    const matchId =
      existingBatchId ??
      batches.find((b) => b.prompt.trim() === text)?.id;

    operationLockRef.current = true;
    setOperationError("");
    setRetryRequest(null);
    setBusyId(matchId ?? "new");
    let batchId = matchId;
    try {
      if (!batchId) {
        const batchRes = await fetch("/api/expert/batches", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ prompt: text }),
        });
        const batchData = await batchRes.json();
        if (!batchRes.ok) throw new Error(batchData.error || "Could not create batch.");
        batchId = batchData.id;
        const createdId = batchId;
        if (createdId) {
          setBatches((prev) =>
            prev.some((batch) => batch.id === createdId)
              ? prev
              : [{ id: createdId, prompt: text, lastGeneratedAt: Date.now(), images: [] }, ...prev]
          );
          setBusyId(createdId);
        }
      }

      const response = await fetch("/api/images/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt: text,
          orientation,
          modelIds: selected,
          source: "expert",
          sourceId: batchId,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Image generation failed.");

      const stamp = formatStamp();
      const generated: ImageResult[] = (data.images ?? []).map(
        (img: { id?: string; modelId: string; url: string }) => ({
          id: img.id ?? uid(),
          modelId: img.modelId,
          url: img.url,
          generatedAt: stamp,
        })
      );

      if (generated.length > 0) {
        // Bump server-side recency whenever images land so reload order matches the feed.
        if (batchId) {
          fetch(`/api/expert/batches/${batchId}`, { method: "PUT" }).catch(() => {});
        }
        setBatches((prev) => {
          const idx = prev.findIndex((b) => b.id === batchId);
          if (idx >= 0) {
            const batch = prev[idx];
            const updated: Batch = {
              ...batch,
              images: [...batch.images, ...generated],
              lastGeneratedAt: Date.now(),
            };
            return [updated, ...prev.filter((_, i) => i !== idx)];
          }
          const created: Batch = {
            id: batchId ?? uid(),
            prompt: text,
            lastGeneratedAt: Date.now(),
            images: generated,
          };
          return [created, ...prev];
        });
      }

      if (data.errors?.length) {
        setOperationError(
          `Some models failed: ${data.errors
            .map((e: { modelId: string; error: string }) => `${e.modelId}: ${e.error}`)
            .join("; ")}`
        );
        setRetryRequest({ kind: "generate", prompt: text, batchId });
      }
    } catch (error) {
      setOperationError(error instanceof Error ? error.message : "Image generation failed.");
      // Retry the batch that was created for this run. Using the pre-create
      // match id started a second batch whenever the first attempt failed.
      setRetryRequest({ kind: "generate", prompt: text, batchId });
    } finally {
      operationLockRef.current = false;
      setBusyId(null);
    }
  }

  async function deleteExpertImage(imageId: string) {
    setDeletingImageId(imageId);
    setImageDeleteError("");
    try {
      await deleteGalleryImages([imageId]);
      setBatches((prev) =>
        prev.map((batch) => ({
          ...batch,
          images: batch.images.filter((img) => img.id !== imageId),
        }))
      );
      if (lightboxUrl && imageIdFromUrl(lightboxUrl) === imageId) setLightboxUrl(null);
      setPendingDeleteImageId(null);
    } catch (error) {
      setImageDeleteError(error instanceof Error ? error.message : "Could not delete this image.");
    } finally {
      setDeletingImageId(null);
    }
  }

  function retryOperation() {
    if (!retryRequest || busyId !== null || optimizing) return;
    if (retryRequest.kind === "optimize") runOptimization(retryRequest.prompt);
    else generate(retryRequest.prompt, retryRequest.batchId);
  }

  // Sort a copy so rendering by recency never mutates the state array.
  const sorted = [...batches].sort((a, b) => b.lastGeneratedAt - a.lastGeneratedAt);

  return (
    <div className="flex min-h-0 flex-1">
      <aside className="hidden w-[260px] shrink-0 flex-col border-r border-line bg-raised/40 lg:flex">
        <div className="px-4 pt-4 pb-2">
          <div className="text-[11px] uppercase tracking-[0.14em] text-ink-muted">Models</div>
          <p className="mt-1 text-[12px] text-ink-muted">
            Multi-select up to 4. Checked models run on generate.
          </p>
        </div>
        <ul className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
          {models.map((model) => {
            const on = selected.includes(model.id);
            const blocked = !on && selected.length >= 4;
            return (
              <li key={model.id}>
                <button
                  disabled={blocked}
                  onClick={() => toggleModel(model.id)}
                  className={`mb-0.5 flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left ${on ? "bg-ink text-paper" : "hover:bg-paper-2 disabled:opacity-40"
                    }`}
                >
                  {on ? (
                    <IconSquareCheckFilled size={18} stroke={1.75} className="shrink-0 text-indigo" />
                  ) : (
                    <IconSquare size={18} stroke={1.75} className="shrink-0 text-ink-muted" />
                  )}
                  <span className="min-w-0">
                    <span className="block truncate text-[13px] font-medium">{model.name}</span>
                    <span className={`text-[11px] ${on ? "text-paper/60" : "text-ink-muted"}`}>
                      {model.vendor}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        <div className="border-t border-line px-4 py-3 text-[11px] text-ink-muted">
          {selected.length} of 4 selected
        </div>
      </aside>

      <main className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center justify-between border-b border-line px-4 py-3 lg:hidden">
          <div>
            <p className="font-serif text-xl">Expert mode</p>
            <p className="text-[11px] text-ink-muted">Write the prompt · compare models</p>
          </div>
          <button
            onClick={() => setModelsOpen(true)}
            className="inline-flex items-center gap-1 rounded-lg bg-ink px-3 py-1.5 text-xs text-paper"
          >
            <IconCpu size={14} stroke={1.75} />
            Models · {selected.length}/4
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-[1000px] px-4 py-6">
            <header className="mb-5 hidden lg:block">
              <h1 className="font-serif text-3xl">Expert mode</h1>
              <p className="mt-1 text-sm text-ink-muted">
                Write your own prompt. Each prompt is a batch — new runs stay with it and jump the
                batch to the top.
              </p>
            </header>

            <div className="rounded-3xl border border-line bg-raised p-4">
              <textarea
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                disabled={optimizing || optimizedPreview !== null}
                rows={5}
                placeholder="Write the prompt you want to compare across models…"
                className="w-full resize-y rounded-2xl border border-line bg-paper/50 px-4 py-3 text-sm leading-relaxed outline-none focus:border-indigo disabled:opacity-70"
              />
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <select
                  aria-label="Aspect ratio"
                  value={orientation}
                  onChange={(e) => setOrientation(e.target.value as "square" | "portrait" | "landscape")}
                  disabled={optimizing || optimizedPreview !== null}
                  className="rounded-full border border-line bg-paper/50 px-3 py-2 text-sm outline-none focus:border-indigo disabled:opacity-40"
                >
                  <option value="square">1:1 (Square)</option>
                  <option value="portrait">2:3 (Portrait)</option>
                  <option value="landscape">3:2 (Landscape)</option>
                </select>
                <button
                  onClick={optimizePrompt}
                  disabled={!prompt.trim() || optimizing || optimizedPreview !== null}
                  className="inline-flex items-center gap-1.5 rounded-full border border-line px-4 py-2 text-sm hover:bg-paper-2 disabled:opacity-40"
                >
                  <IconWand size={16} stroke={1.75} />
                  {optimizing ? "Optimizing…" : "Optimize prompt"}
                </button>
                <button
                  onClick={() => generate()}
                  disabled={!prompt.trim() || selected.length === 0 || busyId !== null || optimizing || optimizedPreview !== null}
                  aria-busy={busyId !== null}
                  className="inline-flex items-center gap-1.5 rounded-full bg-indigo px-4 py-2 text-sm font-medium text-white hover:bg-indigo-deep disabled:opacity-40"
                >
                  {/* Swap the play icon for a spinner while any generation request is in flight. */}
                  {busyId !== null ? (
                    <IconLoader2 size={16} stroke={1.75} className="animate-spin" />
                  ) : (
                    <IconPlayerPlay size={16} stroke={1.75} />
                  )}
                  {busyId !== null
                    ? "Generating…"
                    : `Generate with ${selected.length || 0} model${selected.length === 1 ? "" : "s"}`}
                </button>
                <span className="text-[11px] text-ink-muted">
                  Same prompt text joins the existing batch.
                </span>
              </div>
              {imageDeleteError && (
                <p role="alert" className="mt-4 rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">
                  {imageDeleteError}
                </p>
              )}
              {operationError && (
                <div
                  role="alert"
                  className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
                >
                  <span>{operationError}</span>
                  {retryRequest && (
                    <button
                      onClick={retryOperation}
                      disabled={busyId !== null || optimizing}
                      className="rounded-lg border border-red-200 px-3 py-1.5 font-medium hover:bg-red-100 disabled:opacity-50"
                    >
                      Retry {retryRequest.kind === "optimize" ? "optimization" : "generation"}
                    </button>
                  )}
                </div>
              )}
              {optimizedPreview && (
                <section
                  aria-labelledby="optimized-prompt-title"
                  className="mt-4 rounded-2xl border border-indigo/30 bg-paper p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h2 id="optimized-prompt-title" className="text-sm font-semibold">
                        Review optimized prompt
                      </h2>
                      <p className="mt-1 text-xs text-ink-muted">
                        The original stays unchanged until you apply this version.
                      </p>
                    </div>
                  </div>
                  <div className="mt-3 grid gap-3 md:grid-cols-2">
                    <div>
                      <p className="mb-1 text-[11px] font-medium uppercase tracking-wide text-ink-muted">
                        Original prompt
                      </p>
                      <p className="min-h-28 rounded-xl border border-line bg-raised px-3 py-2.5 text-sm leading-relaxed">
                        {optimizedPreview.original}
                      </p>
                    </div>
                    <div>
                      <label
                        htmlFor="optimized-prompt-preview"
                        className="mb-1 block text-[11px] font-medium uppercase tracking-wide text-ink-muted"
                      >
                        Editable optimized prompt
                      </label>
                      <textarea
                        id="optimized-prompt-preview"
                        value={optimizedPreview.value}
                        onChange={(e) =>
                          setOptimizedPreview((current) =>
                            current ? { ...current, value: e.target.value } : current
                          )
                        }
                        rows={4}
                        className="w-full resize-y rounded-xl border border-line bg-raised px-3 py-2.5 text-sm leading-relaxed outline-none focus:border-indigo"
                      />
                    </div>
                  </div>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      onClick={() => {
                        setPrompt(optimizedPreview.value);
                        setOptimizedPreview(null);
                      }}
                      disabled={!optimizedPreview.value.trim()}
                      className="rounded-full bg-indigo px-4 py-2 text-sm font-medium text-white hover:bg-indigo-deep disabled:opacity-40"
                    >
                      Apply optimized prompt
                    </button>
                    <button
                      onClick={() => setOptimizedPreview(null)}
                      className="rounded-full border border-line px-4 py-2 text-sm hover:bg-paper-2"
                    >
                      Keep original
                    </button>
                  </div>
                </section>
              )}
            </div>

            <div className="mt-8 space-y-8">
              {/* Show an in-progress status card while waiting for image generation to return. */}
              {busyId !== null && (
                <div
                  role="status"
                  aria-live="polite"
                  className="flex items-center gap-3 rounded-3xl border border-indigo/30 bg-indigo/5 px-5 py-4 text-sm text-ink"
                >
                  <IconLoader2 size={18} stroke={1.75} className="shrink-0 animate-spin text-indigo" />
                  <span>
                    Generating {selected.length} image{selected.length === 1 ? "" : "s"}…
                  </span>
                </div>
              )}
              {sorted.map((batch) => (
                <article key={batch.id} className="rounded-3xl border border-line bg-raised p-5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="w-full">
                      <p className="text-[11px] font-medium uppercase tracking-wide text-ink-muted">
                        Submitted prompt for this batch
                      </p>
                      <p className="mt-1 text-sm leading-relaxed">{batch.prompt}</p>
                    </div>
                    <button
                      onClick={() => generate(batch.prompt, batch.id)}
                      disabled={busyId !== null || selected.length === 0 || optimizing}
                      className="inline-flex shrink-0 items-center gap-1 rounded-full border border-line px-3 py-1.5 text-xs hover:bg-paper-2 disabled:opacity-40"
                    >
                      <IconRefresh
                        size={14}
                        stroke={1.75}
                        className={busyId === batch.id ? "animate-spin" : undefined}
                      />
                      {busyId === batch.id ? "Generating…" : "Generate again"}
                    </button>
                  </div>
                  <p className="mt-1 text-[11px] text-ink-muted">
                    {batch.images.length} image{batch.images.length === 1 ? "" : "s"} · grouped by
                    prompt
                  </p>
                  <div className="mt-4">
                    <MasonryColumnLayout
                      items={batch.images}
                      columnSpec={MASONRY_COLUMN_SPECS.expert}
                      gapClassName="gap-3"
                      getKey={(img) => img.id}
                      renderItem={(img) => (
                        <figure className="overflow-hidden rounded-2xl border border-line bg-paper-2">
                          <button
                            type="button"
                            onClick={() => setLightboxUrl(img.url)}
                            aria-label="View full size image"
                            className="block w-full cursor-zoom-in"
                          >
                            {/* Keep intrinsic aspect from generation (square, portrait, landscape)
                                instead of cropping every thumbnail to 1:1. */}
                            <img src={img.url} alt="" className="block h-auto w-full" />
                          </button>
                          <figcaption className="flex items-center justify-between gap-2 px-3 py-2">
                            <div className="text-[12px] font-medium">{modelLabel(img.modelId)}</div>
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => downloadImage(img.url)}
                                aria-label="Download generated image"
                                title="Download generated image"
                                className="inline-flex shrink-0 items-center justify-center rounded-lg p-1.5 text-ink-muted hover:bg-paper hover:text-ink"
                              >
                                <IconDownload size={13} stroke={1.75} />
                              </button>
                              <button
                                type="button"
                                disabled={deletingImageId === img.id}
                                onClick={() => {
                                  setImageDeleteError("");
                                  setPendingDeleteImageId(img.id);
                                }}
                                aria-label="Delete generated image"
                                title="Delete generated image"
                                className="inline-flex shrink-0 items-center justify-center rounded-lg p-1.5 text-red-600 hover:bg-red-50 disabled:opacity-50"
                              >
                                <IconTrash size={13} stroke={1.75} />
                              </button>
                            </div>
                          </figcaption>
                        </figure>
                      )}
                    />
                  </div>
                </article>
              ))}
            </div>
          </div>
        </div>
      </main>

      {lightboxUrl && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Generated image preview"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black p-4"
          onClick={() => setLightboxUrl(null)}
        >
          <button
            type="button"
            onClick={() => setLightboxUrl(null)}
            aria-label="Close image preview"
            className="absolute right-4 top-4 rounded-full bg-white/10 p-2 text-white transition hover:bg-white/20"
          >
            <IconX size={20} stroke={1.75} />
          </button>
          {(() => {
            const fromUrl = imageIdFromUrl(lightboxUrl);
            const fromBatch = batches
              .flatMap((batch) => batch.images)
              .find((img) => img.url === lightboxUrl)?.id;
            const imageId = fromBatch ?? fromUrl;
            return (
              <div
                className="absolute left-4 top-4 flex items-center gap-2"
                onClick={(event) => event.stopPropagation()}
              >
                <button
                  type="button"
                  onClick={() => downloadImage(lightboxUrl)}
                  aria-label="Download generated image"
                  className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-2 text-sm text-white backdrop-blur-sm hover:bg-white/25"
                >
                  <IconDownload size={16} stroke={1.75} />
                  Download
                </button>
                {imageId && (
                  <button
                    type="button"
                    disabled={deletingImageId === imageId}
                    onClick={() => {
                      setImageDeleteError("");
                      setPendingDeleteImageId(imageId);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-full bg-red-600/90 px-3 py-2 text-sm text-white hover:bg-red-600 disabled:opacity-50"
                  >
                    <IconTrash size={16} stroke={1.75} />
                    {deletingImageId === imageId ? "Deleting…" : "Delete"}
                  </button>
                )}
              </div>
            );
          })()}
          <img
            src={lightboxUrl}
            alt="Generated image full screen"
            className="max-h-full max-w-full object-contain"
            onClick={(event) => event.stopPropagation()}
          />
        </div>
      )}

      {pendingDeleteImageId && (
        <ConfirmDeleteModal
          title="Delete image?"
          description="This permanently removes this image from your gallery. This action can’t be undone."
          pending={deletingImageId === pendingDeleteImageId}
          error={imageDeleteError}
          onCancel={() => {
            setPendingDeleteImageId(null);
            setImageDeleteError("");
          }}
          onConfirm={() => void deleteExpertImage(pendingDeleteImageId)}
        />
      )}

      {modelsOpen && (
        <div className="fixed inset-0 z-20 flex bg-ink/30 lg:hidden" onClick={() => setModelsOpen(false)}>
          <div
            className="ml-auto flex h-full w-full max-w-sm flex-col bg-paper"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-line px-5 py-4">
              <h2 className="font-serif text-2xl">Models</h2>
              <button onClick={() => setModelsOpen(false)} className="text-ink-muted" aria-label="Close">
                <IconX size={18} stroke={1.75} />
              </button>
            </div>
            <ul className="flex-1 overflow-y-auto p-3">
              {models.map((model) => {
                const on = selected.includes(model.id);
                return (
                  <li key={model.id}>
                    <button
                      onClick={() => toggleModel(model.id)}
                      className={`mb-1 flex w-full items-center justify-between rounded-xl px-3 py-3 ${on ? "bg-ink text-paper" : "bg-raised"
                        }`}
                    >
                      <span>
                        <span className="block text-sm font-medium">{model.name}</span>
                        <span className={`text-[11px] ${on ? "text-paper/60" : "text-ink-muted"}`}>
                          {model.vendor}
                        </span>
                      </span>
                      {on ? (
                        <IconSquareCheckFilled size={18} stroke={1.75} className="text-indigo" />
                      ) : (
                        <IconSquare size={18} stroke={1.75} className="text-ink-muted" />
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      )}
    </div>
  );
}

function uid() {
  return Math.random().toString(36).slice(2, 9);
}
