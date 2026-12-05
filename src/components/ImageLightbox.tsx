import { IconDownload, IconTrash, IconX } from "@tabler/icons-react";
import { useEffect } from "react";
import { downloadImage } from "../catalog/downloadImage";

/**
 * Full-screen image preview on a black backdrop. Toolbar actions live in a dedicated
 * top row so the image never sits underneath download, delete, or close controls.
 */
export function ImageLightbox({
  imageUrl,
  onClose,
  onDelete,
  deleting,
  alt = "Generated image full screen",
}: {
  imageUrl: string;
  onClose: () => void;
  onDelete?: () => void;
  deleting?: boolean;
  alt?: string;
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Generated image preview"
      className="fixed inset-0 z-50 flex flex-col bg-black"
      onClick={onClose}
    >
      <div
        className="flex shrink-0 items-center justify-between gap-3 px-4 pb-2 pt-4 sm:px-6 sm:pt-6"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => downloadImage(imageUrl)}
            aria-label="Download generated image"
            className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-2 text-sm text-white backdrop-blur-sm hover:bg-white/25"
          >
            <IconDownload size={16} stroke={1.75} />
            Download
          </button>
          {onDelete && (
            <button
              type="button"
              disabled={deleting}
              onClick={onDelete}
              className="inline-flex items-center gap-1.5 rounded-full bg-red-600/90 px-3 py-2 text-sm text-white hover:bg-red-600 disabled:opacity-50"
            >
              <IconTrash size={16} stroke={1.75} />
              {deleting ? "Deleting…" : "Delete"}
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close image preview"
          className="shrink-0 rounded-full bg-white/10 p-2 text-white transition hover:bg-white/20"
        >
          <IconX size={20} stroke={1.75} />
        </button>
      </div>
      <div
        className="flex min-h-0 flex-1 items-center justify-center px-4 pb-4 pt-2 sm:px-6 sm:pb-6"
        onClick={onClose}
      >
        <img
          src={imageUrl}
          alt={alt}
          className="max-h-full max-w-full object-contain"
          onClick={(event) => event.stopPropagation()}
        />
      </div>
    </div>
  );
}