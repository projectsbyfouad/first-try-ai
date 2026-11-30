/**
 * Shared product-name mark used wherever the brand is shown in the UI.
 *
 * Rendering First Try AI through one component keeps the trademark attached
 * in every surface (sidebar, compact header, sign-in) instead of depending on
 * each call site to remember the legal mark. The TM is a superscript so it
 * reads as a trademark, not as part of the wordmark.
 */

export const BRAND_NAME = "First Try AI";
export const BRAND_MARK = "TM";

type BrandNameProps = {
  className?: string;
};

export function BrandName({ className }: BrandNameProps) {
  // Keep the name and mark on one line so the TM cannot wrap onto its own row
  // in compact headers. The mark is a true superscript, not a full-size suffix.
  return (
    <span className={`whitespace-nowrap ${className ?? ""}`}>
      {BRAND_NAME}
      <sup className="ml-px align-super text-[0.55em] font-semibold leading-none tracking-normal">
        {BRAND_MARK}
      </sup>
    </span>
  );
}
