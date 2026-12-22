import { useSyncExternalStore } from "react";

export type EditorLayout = "wide" | "compact" | "narrow";

const WIDE_LAYOUT_MIN_PX = 1340;
const COMPACT_LAYOUT_QUERY = `(max-width: ${WIDE_LAYOUT_MIN_PX - 1}px)`;
const NARROW_MAX_WIDTH_TOKEN = "--layout-narrow-max-width";
const NARROW_MAX_HEIGHT_TOKEN = "--layout-narrow-max-height";

function layoutToken(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function compactQuery(): MediaQueryList {
  return window.matchMedia(COMPACT_LAYOUT_QUERY);
}

function narrowQuery(): MediaQueryList {
  const width = layoutToken(NARROW_MAX_WIDTH_TOKEN);
  const height = layoutToken(NARROW_MAX_HEIGHT_TOKEN);
  return window.matchMedia(`(max-width: ${width}), (max-height: ${height})`);
}

let layoutQueries: readonly [MediaQueryList, MediaQueryList] | null = null;

function queriesOfLayout(): readonly [MediaQueryList, MediaQueryList] {
  layoutQueries ??= [compactQuery(), narrowQuery()];
  return layoutQueries;
}

function subscribe(listener: () => void): () => void {
  const queries = queriesOfLayout();
  for (const query of queries) query.addEventListener("change", listener);
  return () => {
    for (const query of queries) query.removeEventListener("change", listener);
  };
}

function editorLayout(): EditorLayout {
  const [compact, narrow] = queriesOfLayout();
  if (narrow.matches) return "narrow";
  return compact.matches ? "compact" : "wide";
}

export function isCompactLayout(): boolean {
  return editorLayout() !== "wide";
}

export function useEditorLayout(): EditorLayout {
  return useSyncExternalStore(subscribe, editorLayout);
}
