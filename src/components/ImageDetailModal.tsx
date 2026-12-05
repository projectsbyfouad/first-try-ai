import { IconDownload, IconTrash, IconX } from "@tabler/icons-react";
import { useEffect } from "react";
import { downloadImage } from "../catalog/downloadImage";
import { formatWhen, modelMeta, type GalleryImage } from "../catalog/gallery";

export function ImageDetailModal({
  image,
  onClose,
  onDelete,
  deleting,
}: {
  image: GalleryImage;
  onClose: () => void;
  onDelete?: () => void;
  deleting?: boolean;
}) {
  useEffect(() => {
    // Support keyboard dismissal in addition to backdrop and close-button
    // clicks; remove the global listener as soon as this detail view closes.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const meta = modelMeta(image.modelId);

  // The backdrop closes the modal, while stopping propagation on the panel
  // keeps clicks on the image and metadata from dismissing it accidentally.
  return (
    <div
      className="fixed inset-0 z-30 flex items-stretch bg-ink/50 p-0 md:items-center md:p-6"
      onClick={onClose}
    >
      <div
        className="mx-auto flex h-full w-full max-w-6xl flex-col overflow-hidden bg-paper md:h-auto md:max-h-[90vh] md:flex-row md:rounded-3xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex min-h-0 min-w-0 flex-[2] items-center justify-center bg-ink">
          <img
            src={image.url}
            alt=""
            className="max-h-[55vh] w-full object-contain md:max-h-[90vh]"
          />
        </div>
        <aside className="flex w-full shrink-0 flex-col border-t border-line md:w-[34%] md:border-l md:border-t-0">
          <div className="flex items-center justify-between px-5 py-4">
            <span className="text-[11px] uppercase tracking-[0.16em] text-ink-muted">Details</span>
            <button
              onClick={onClose}
              className="text-ink-muted hover:text-ink"
              aria-label="Close image details"
              title="Close image details"
            >
              <IconX size={18} stroke={1.75} />
            </button>
          </div>
          <dl className="space-y-5 overflow-y-auto px-5 pb-6">
            <Field label="Vendor" value={meta.vendor} />
            <Field label="Image model" value={meta.name} />
            <Field label="Prompt" value={image.prompt} />
            <Field label="Date and time generated" value={formatWhen(image.generatedAt)} />
          </dl>
          {/* Footer actions: always allow downloading; show delete only when the caller supports removal. */}
          <div className="border-t border-line px-5 py-4">
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => downloadImage(image.url)}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-line bg-paper px-4 py-2.5 text-sm font-medium text-ink hover:bg-paper-2"
              >
                <IconDownload size={16} stroke={1.75} />
                Download
              </button>
              {onDelete && (
                <button
                  type="button"
                  disabled={deleting}
                  onClick={onDelete}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-red-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50"
                >
                  <IconTrash size={16} stroke={1.75} />
                  {deleting ? "Deleting…" : "Delete image"}
                </button>
              )}
            </div>
            {onDelete && (
              <p className="mt-2 text-center text-[11px] text-ink-muted">
                Permanently removes this image from your gallery.
              </p>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-[11px] uppercase tracking-[0.14em] text-ink-muted">{label}</dt>
      <dd className="mt-1 text-sm leading-relaxed">{value}</dd>
    </div>
  );
}
