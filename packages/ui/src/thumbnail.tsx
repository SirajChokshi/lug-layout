import type { CatalogItemView, IPaletteThumbnails, PaletteThumbnailsView } from "@brr/client";
import { createContext, useContext, useEffect, useState, useSyncExternalStore } from "react";

const THUMBNAIL_SLOT_PX = 52;
const THUMBNAIL_LOOKAHEAD = "200px";
const NO_THUMBNAILS: PaletteThumbnailsView = { urls: new Map(), failed: new Set() };
const NOT_DRAWN = "Couldn't draw a preview";

type Thumbnailed = Pick<CatalogItemView, "id" | "thumbnail">;

export const ThumbnailsContext = createContext<IPaletteThumbnails | null>(null);

function useScrolledIntoView(node: HTMLElement | null): boolean {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (seen || !node) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        setSeen(true);
        observer.disconnect();
      },
      { rootMargin: THUMBNAIL_LOOKAHEAD },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [seen, node]);
  return seen;
}

function useDrawn(thumbnails: IPaletteThumbnails | null): PaletteThumbnailsView {
  return useSyncExternalStore(
    (listener) => thumbnails?.subscribe(listener) ?? (() => {}),
    () => thumbnails?.snapshot() ?? NO_THUMBNAILS,
  );
}

export function useThumbnailUrl({ id, thumbnail }: Thumbnailed): string | null {
  const thumbnails = useContext(ThumbnailsContext);
  const drawn = useDrawn(thumbnails);
  useEffect(() => {
    if (thumbnail === null) thumbnails?.request(id, true);
  }, [thumbnails, id, thumbnail]);
  return thumbnail ?? drawn.urls.get(id) ?? null;
}

function RenderedThumbnail({ item }: { readonly item: Thumbnailed | undefined }) {
  const thumbnails = useContext(ThumbnailsContext);
  const [node, setNode] = useState<HTMLElement | null>(null);
  const seen = useScrolledIntoView(node);
  const drawn = useDrawn(thumbnails);
  const id = item?.id;
  useEffect(() => {
    if (seen && id !== undefined) thumbnails?.request(id);
  }, [thumbnails, id, seen]);
  const url = id === undefined ? undefined : drawn.urls.get(id);
  if (url) return <img ref={setNode} className="palette-thumb" src={url} alt="" data-thumb={id} />;
  if (id !== undefined && drawn.failed.has(id)) {
    return (
      <span
        ref={setNode}
        className="palette-thumb palette-thumb-empty palette-thumb-failed"
        role="img"
        aria-label={NOT_DRAWN}
        title={NOT_DRAWN}
        data-thumb-failed={id}
      />
    );
  }
  return <span ref={setNode} className="palette-thumb palette-thumb-empty" aria-hidden="true" />;
}

export function Thumbnail({ item }: { readonly item: Thumbnailed | undefined }) {
  if (!item?.thumbnail) return <RenderedThumbnail item={item} />;
  return (
    <img
      className="palette-thumb"
      src={item.thumbnail}
      alt=""
      width={THUMBNAIL_SLOT_PX}
      height={THUMBNAIL_SLOT_PX}
      loading="lazy"
      decoding="async"
      data-thumb={item.id}
    />
  );
}
