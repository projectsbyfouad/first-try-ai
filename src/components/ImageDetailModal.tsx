import { IconX } from "@tabler/icons-react";
import { useEffect } from "react";
import { formatWhen, modelMeta, type GalleryImage } from "../catalog/gallery";

export function ImageDetailModal({
  image,
  onClose,
}: {
  image: GalleryImage;
  onClose: () => void;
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
