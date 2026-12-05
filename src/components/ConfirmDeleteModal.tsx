/**
 * Reusable in-app confirmation dialog for destructive delete actions.
 *
 * Renders above page content and lightboxes (z-[60]) so users always get a
 * consistent UI-based confirmation rather than browser-native `window.confirm`.
 */
import { useId } from "react";
import { IconLoader2, IconTrash } from "@tabler/icons-react";

interface ConfirmDeleteModalProps {
  /** Short heading shown at the top of the dialog (e.g., "Delete image?"). */
  title: string;
  /** Explanatory copy describing what will be removed and that it cannot be undone. */
  description: string;
  /** Optional error message displayed if the delete request fails. */
  error?: string;
  /** Disables actions and shows pendingLabel while the delete request is in flight. */
  pending?: boolean;
  /** Label for the confirm button when idle. Defaults to "Delete". */
  confirmLabel?: string;
  /** Label for the confirm button while pending. Defaults to "Deleting…". */
  pendingLabel?: string;
  /** Called when the user cancels or clicks the backdrop while not pending. */
  onCancel: () => void;
  /** Called when the user confirms the deletion. */
  onConfirm: () => void;
}

export function ConfirmDeleteModal({
  title,
  description,
  error,
  pending = false,
  confirmLabel = "Delete",
  pendingLabel = "Deleting…",
  onCancel,
  onConfirm,
}: ConfirmDeleteModalProps) {
  const titleId = useId();

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-ink/50 p-4"
      onClick={() => {
        if (!pending) onCancel();
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="w-full max-w-md rounded-3xl border border-line bg-paper p-6 shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <h2 id={titleId} className="font-serif text-2xl">
          {title}
        </h2>
        <p className="mt-2 text-sm text-ink-muted">{description}</p>
        {error && (
          <p role="alert" className="mt-3 text-sm text-red-700">
            {error}
          </p>
        )}
        <div className="mt-6 flex flex-wrap justify-end gap-2">
          <button
            type="button"
            disabled={pending}
            onClick={onCancel}
            className="rounded-xl border border-line px-4 py-2.5 text-sm hover:bg-paper-2 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={pending}
            aria-busy={pending}
            onClick={onConfirm}
            className="inline-flex items-center gap-1.5 rounded-xl bg-red-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50"
          >
            {pending ? (
              <IconLoader2 size={16} stroke={1.75} className="animate-spin" />
            ) : (
              <IconTrash size={16} stroke={1.75} />
            )}
            {pending ? pendingLabel : confirmLabel}
          </button>
        </div>
      </section>
    </div>
  );
}
