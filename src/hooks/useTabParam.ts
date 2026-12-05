import { useCallback } from "react";
import { useSearchParams } from "react-router-dom";

/**
 * Keep the active page tab in the `tab` query param so a refresh (and shared
 * links) restore the same panel instead of always falling back to the first tab.
 *
 * Missing or unknown values use `defaultTab`. The default is omitted from the
 * URL so `/ideas` and `/ideas?tab=prompts` mean the same thing. Tab changes
 * replace history rather than pushing, so Back still leaves the page instead
 * of stepping through each tab click.
 */
export function useTabParam<const T extends string>(
  tabs: readonly T[],
  defaultTab: T
): [T, (next: T) => void] {
  const [searchParams, setSearchParams] = useSearchParams();
  const raw = searchParams.get("tab");
  const tab = raw && tabs.includes(raw as T) ? (raw as T) : defaultTab;

  const setTab = useCallback(
    (next: T) => {
      setSearchParams(
        (prev) => {
          const nextParams = new URLSearchParams(prev);
          if (next === defaultTab) nextParams.delete("tab");
          else nextParams.set("tab", next);
          return nextParams;
        },
        { replace: true }
      );
    },
    [defaultTab, setSearchParams]
  );

  return [tab, setTab];
}
