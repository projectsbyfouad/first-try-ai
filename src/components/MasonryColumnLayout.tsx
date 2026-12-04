import { Fragment, useEffect, useMemo, useState, type ReactNode } from "react";

/** Responsive column counts aligned with Tailwind `sm`/`md`/`lg`/`xl` breakpoints. */
export type MasonryBreakpointColumns = {
  base: number;
  sm?: number;
  md?: number;
  lg?: number;
  xl?: number;
};

/** Presets mirror the former CSS `columns-*` layouts used across gallery surfaces. */
export const MASONRY_COLUMN_SPECS = {
  expert: { base: 2, sm: 3, lg: 4 },
  gallery5: { base: 2, sm: 3, md: 4, lg: 5 },
  gallery7: { base: 2, sm: 3, md: 4, lg: 5, xl: 7 },
} as const satisfies Record<string, MasonryBreakpointColumns>;

/** Pick the active column count for a viewport width from a breakpoint spec. */
export function resolveMasonryColumnCount(
  width: number,
  spec: MasonryBreakpointColumns,
): number {
  if (width >= 1280 && spec.xl != null) return spec.xl;
  if (width >= 1024 && spec.lg != null) return spec.lg;
  if (width >= 768 && spec.md != null) return spec.md;
  if (width >= 640 && spec.sm != null) return spec.sm;
  return spec.base;
}

/** Re-render when the viewport crosses masonry breakpoints so column buckets update. */
export function useMasonryColumnCount(spec: MasonryBreakpointColumns): number {
  const [count, setCount] = useState(() =>
    typeof window !== "undefined"
      ? resolveMasonryColumnCount(window.innerWidth, spec)
      : spec.base,
  );

  useEffect(() => {
    const onResize = () => {
      setCount(resolveMasonryColumnCount(window.innerWidth, spec));
    };
    onResize();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [spec]);

  return count;
}

/**
 * Assign items to columns in row-major order (0, 1, 2 … across the first row, then
 * wrap). Each column stacks vertically so heights stay intrinsic (masonry packing).
 */
export function splitRoundRobin<T>(items: readonly T[], columnCount: number): T[][] {
  const columns = Math.max(1, columnCount);
  const buckets: T[][] = Array.from({ length: columns }, () => []);
  items.forEach((item, index) => {
    buckets[index % columns].push(item);
  });
  return buckets;
}

/**
 * Flex-column masonry: items flow left-to-right in source order while columns
 * grow downward at unequal rates (no shared row height like CSS grid).
 */
export function MasonryColumnLayout<T>({
  items,
  columnSpec,
  className,
  columnClassName,
  gapClassName = "gap-2",
  renderItem,
  getKey,
}: {
  items: readonly T[];
  columnSpec: MasonryBreakpointColumns;
  className?: string;
  columnClassName?: string;
  gapClassName?: string;
  renderItem: (item: T) => ReactNode;
  getKey: (item: T) => string;
}) {
  const columnCount = useMasonryColumnCount(columnSpec);
  const columns = useMemo(
    () => splitRoundRobin(items, columnCount),
    [items, columnCount],
  );

  return (
    <div className={`flex ${gapClassName} ${className ?? ""}`}>
      {columns.map((columnItems, columnIndex) => (
        <div
          key={columnIndex}
          className={`flex min-w-0 flex-1 flex-col ${gapClassName} ${columnClassName ?? ""}`}
        >
          {columnItems.map((item) => (
            <Fragment key={getKey(item)}>{renderItem(item)}</Fragment>
          ))}
        </div>
      ))}
    </div>
  );
}