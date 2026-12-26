import type { CatalogItemView, IPaletteThumbnails, PaletteThumbnailsView } from "@brr/client";
import {
  createContext,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

const THUMBNAIL_SLOT_PX = 52;
const THUMBNAIL_LOOKAHEAD = "200px";
const NO_THUMBNAILS: PaletteThumbnailsView = { urls: new Map(), failed: new Set() };
const NOT_DRAWN = "Couldn't draw a preview";

type Thumbnailed = Pick<CatalogItemView, "id" | "thumbnail" | "planSketch">;

export const ThumbnailsContext = createContext<IPaletteThumbnails | null>(null);

function useInView(node: HTMLElement | null): boolean {
  const [inView, setInView] = useState(false);
  useEffect(() => {
    if (!node) return;
    const observer = new IntersectionObserver(
      (entries) => setInView(entries.at(-1)?.isIntersecting ?? false),
      { rootMargin: THUMBNAIL_LOOKAHEAD },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [node]);
  return inView;
}

function RenderedThumbnail({ item }: { readonly item: Thumbnailed | undefined }) {
  const thumbnails = useContext(ThumbnailsContext);
  const [node, setNode] = useState<HTMLElement | null>(null);
  const drawn = useSyncExternalStore(
    (listener) => thumbnails?.subscribe(listener) ?? (() => {}),
    () => thumbnails?.snapshot() ?? NO_THUMBNAILS,
  );
  const id = item?.id;
  const url = id === undefined ? undefined : drawn.urls.get(id);
  const inView = useInView(node);
  useEffect(() => {
    if (inView && id !== undefined) return thumbnails?.request(id);
  }, [thumbnails, id, inView]);
  if (url) return <img className="palette-thumb" src={url} alt="" data-thumb={id} />;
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
  if (item?.planSketch !== undefined) {
    return (
      <img ref={setNode} className="palette-thumb" src={item.planSketch} alt="" data-sketch={id} />
    );
  }
  return <span ref={setNode} className="palette-thumb palette-thumb-empty" aria-hidden="true" />;
}

export function PriorityThumbnail({
  item,
  fallback,
}: {
  readonly item: Thumbnailed;
  readonly fallback: ReactNode;
}) {
  const thumbnails = useContext(ThumbnailsContext);
  const drawn = useSyncExternalStore(
    (listener) => thumbnails?.subscribe(listener) ?? (() => {}),
    () => thumbnails?.snapshot() ?? NO_THUMBNAILS,
  );
  const { id, thumbnail } = item;
  useEffect(() => {
    if (!thumbnail) return thumbnails?.request(id, true);
  }, [thumbnails, id, thumbnail]);
  const url = thumbnail || drawn.urls.get(id);
  return url ? <img className="palette-thumb" src={url} alt="" data-thumb={id} /> : fallback;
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
