import { IconBook } from "@tabler/icons-react";

/**
 * Outbound link to the hosted product guide.
 *
 * Usage instructions live on a separate docs site rather than being copied
 * into this app, so every in-product "how to use" control should go through
 * this component and keep the same destination, new-tab behavior, and label.
 *
 * The guide currently ships from the Railway preview host. Switch DOCS_URL to
 * https://docs.firsttry.ai once that custom domain is attached.
 */
export const DOCS_URL = "https://ftai-documentation-production.up.railway.app";

type DocsLinkProps = {
  compact?: boolean;
};

export function DocsLink({ compact = false }: DocsLinkProps) {
  const label = "How to use";
  const ariaLabel = "How to use First Try AI (opens documentation)";

  if (compact) {
    // Icon-only control matches the compact header's nav buttons and keeps the
    // trademark wordmark from competing with another text label.
    return (
      <a
        href={DOCS_URL}
        target="_blank"
        rel="noopener noreferrer"
        className="rounded-full p-2 text-ink-muted"
        aria-label={ariaLabel}
      >
        <IconBook size={18} stroke={1.75} />
      </a>
    );
  }

  return (
    <a
      href={DOCS_URL}
      target="_blank"
      rel="noopener noreferrer"
      className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-sm text-ink-muted hover:bg-raised hover:text-ink"
      aria-label={ariaLabel}
    >
      <IconBook size={18} stroke={1.75} />
      {label}
    </a>
  );
}
