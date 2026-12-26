import {
  colorDisplayName,
  libraryPartItem,
  UNSEATED_REASON,
  type ILibraryPartPlacer,
  type IPaletteDrag,
  type LibraryPartHit,
  type LibraryPartShelf,
  type LibraryPlacementView,
  type LibrarySearchView,
} from "@brr/client";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { BudgetBadge } from "./library-budget.tsx";
import { PaletteDragSurface } from "./palette-drag-surface.tsx";
import { pickDragProps } from "./palette-drag.ts";

const SWATCHES_SHOWN = 16;
const SHELF_ROWS_SHOWN = 30;
const UNSHELVED = "Other parts";
const PREPARE_AFTER_HOVER_MS = 80;
const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

type HitColor = LibraryPartHit["colors"][number];

export function useLibraryPlacement(placer: ILibraryPartPlacer): LibraryPlacementView {
  return useSyncExternalStore(
    (listener) => placer.subscribe(listener),
    () => placer.view(),
  );
}

export function defaultColor(
  hit: Pick<LibraryPartHit, "colors">,
  preferred: number | null,
): HitColor | undefined {
  return hit.colors.find((color) => color.code === preferred) ?? hit.colors[0];
}

interface PrepareHandlers {
  readonly onPointerEnter: () => void;
  readonly onPointerLeave: () => void;
  readonly onFocus: () => void;
}

function usePrepareOnHover(
  placer: ILibraryPartPlacer,
  part: LibraryPartHit["part"],
): (color: HitColor | undefined) => PrepareHandlers {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancel = (): void => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );
  return (color) => ({
    onPointerEnter: () => {
      cancel();
      if (color)
        timer.current = setTimeout(() => placer.prepare(part, color), PREPARE_AFTER_HOVER_MS);
    },
    onPointerLeave: cancel,
    onFocus: () => {
      cancel();
      if (color) placer.prepare(part, color);
    },
  });
}

export function LibraryPartRow({
  hit,
  placer,
  drag,
  placement,
  preferredColor,
  held,
  readOnly,
  highlighted = false,
}: {
  readonly hit: Pick<LibraryPartHit, "part" | "colors">;
  readonly placer: ILibraryPartPlacer;
  readonly drag: IPaletteDrag;
  readonly placement: LibraryPlacementView;
  readonly preferredColor: number | null;
  readonly held: string | null;
  readonly readOnly: boolean;
  readonly highlighted?: boolean;
}) {
  const [allColors, setAllColors] = useState(false);
  const { part } = hit;
  const chosen = defaultColor(hit, preferredColor);
  const shown = allColors ? hit.colors : hit.colors.slice(0, SWATCHES_SHOWN);
  const busy = placement.pending !== null;
  const pendingHere = placement.pending?.part === part.id;
  const refused = placement.refused?.part === part.id ? placement.refused : null;
  const prepare = usePrepareOnHover(placer, part);
  const isHeld = (color: HitColor | undefined): boolean =>
    color !== undefined && held === libraryPartItem(part.id, color.code);
  const place = (color: HitColor | undefined): void => {
    if (color) void placer.place(part, color);
  };
  const dragged = (color: HitColor | undefined) =>
    color && !readOnly ? pickDragProps(drag, part.id, () => placer.place(part, color)) : {};
  const rowRef = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (highlighted) rowRef.current?.scrollIntoView({ block: "nearest" });
  }, [highlighted]);
  return (
    <li
      ref={rowRef}
      className="palette-result library-part"
      data-library-part={part.id}
      data-unplaceable={part.unplaceable === true ? part.id : undefined}
      data-highlighted={highlighted}
    >
      <button
        type="button"
        className="palette-result-main"
        disabled={readOnly || busy || chosen === undefined}
        aria-busy={pendingHere}
        aria-pressed={hit.colors.some(isHeld)}
        title={chosen ? `Place ${part.title} in ${colorDisplayName(chosen.name)}` : undefined}
        onClick={() => place(chosen)}
        {...(readOnly ? {} : prepare(chosen))}
        {...dragged(chosen)}
      >
        <PaletteDragSurface draggable={chosen !== undefined && !readOnly} />
        <span className="palette-result-title">
          <span className="palette-number">{part.id}</span>
          {part.title}
        </span>
        <span className="palette-result-meta">
          <span className="palette-tag">{part.category}</span>
          {part.rebrickable !== part.id && (
            <span className="palette-alias" title="Rebrickable part number">
              {part.rebrickable}
            </span>
          )}
          <span>
            {pendingHere
              ? "loading…"
              : `${hit.colors.length} ${hit.colors.length === 1 ? "colour" : "colours"}`}
          </span>
          <BudgetBadge itemId={chosen ? libraryPartItem(part.id, chosen.code) : undefined} />
        </span>
      </button>
      <div className="palette-swatches" role="group" aria-label={`${part.title} colours`}>
        {shown.map((color) => (
          <button
            key={color.code}
            type="button"
            className="palette-swatch"
            data-library-item={`${part.id}@${color.code}`}
            aria-pressed={isHeld(color)}
            aria-label={`${part.title} in ${colorDisplayName(color.name)}`}
            title={`${colorDisplayName(color.name)} (LDraw ${color.code})`}
            style={{ background: color.rgb }}
            disabled={readOnly || busy}
            onClick={() => place(color)}
            {...(readOnly ? {} : prepare(color))}
            {...dragged(color)}
          >
            <PaletteDragSurface draggable={!readOnly} />
          </button>
        ))}
        {hit.colors.length > shown.length && (
          <button type="button" className="palette-more-colors" onClick={() => setAllColors(true)}>
            +{hit.colors.length - shown.length}
          </button>
        )}
      </div>
      {refused ? (
        <p
          className="palette-hint library-refused"
          data-library-refused={`${refused.part}@${refused.color}`}
        >
          {refused.transient ? "Couldn't load" : "Not placeable"}: {refused.reason}
        </p>
      ) : (
        part.unplaceable === true && (
          <p className="palette-hint library-refused" data-library-unplaceable={part.id}>
            Not placeable: {UNSEATED_REASON}
          </p>
        )
      )}
    </li>
  );
}

interface ShelfProps {
  readonly placer: ILibraryPartPlacer;
  readonly drag: IPaletteDrag;
  readonly placement: LibraryPlacementView;
  readonly preferredColor: number | null;
  readonly held: string | null;
  readonly readOnly: boolean;
}

function PartShelf({ shelf, ...props }: ShelfProps & { readonly shelf: LibraryPartShelf }) {
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState(SHELF_ROWS_SHOWN);
  const { parts } = shelf;
  const more = Math.min(parts.length - shown, SHELF_ROWS_SHOWN);
  return (
    <details
      className="palette-section palette-part-shelf"
      data-part-shelf={shelf.group ?? ""}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        <span>{shelf.group ?? UNSHELVED}</span>
        <span className="palette-count">{integer.format(parts.length)}</span>
      </summary>
      {open && (
        <ul className="palette-results library-results" aria-label={shelf.group ?? UNSHELVED}>
          {parts.slice(0, shown).map((part) => (
            <LibraryPartRow key={part.id} {...props} hit={{ part, colors: part.colors }} />
          ))}
        </ul>
      )}
      {open && more > 0 && (
        <button
          type="button"
          className="palette-more-parts"
          onClick={() => setShown(shown + SHELF_ROWS_SHOWN)}
        >
          Show {more} more of {integer.format(parts.length - shown)}
        </button>
      )}
    </details>
  );
}

export function PartShelves({
  library,
  placer,
  drag,
  preferredColor,
  held,
  readOnly,
}: {
  readonly library: LibrarySearchView;
  readonly placer: ILibraryPartPlacer;
  readonly drag: IPaletteDrag;
  readonly preferredColor: number | null;
  readonly held: string | null;
  readonly readOnly: boolean;
}) {
  const placement = useLibraryPlacement(placer);
  const shelved = library.shelves.length > 0;
  useEffect(() => {
    if (!readOnly && shelved) placer.warm();
  }, [placer, readOnly, shelved]);
  if (library.status === "unavailable") {
    return (
      <p className="palette-hint" data-library-error title={library.error ?? undefined}>
        Library unavailable
      </p>
    );
  }
  if (!shelved) {
    return library.status === "off" ? null : (
      <p className="palette-hint" data-part-shelves="loading">
        Loading the parts library…
      </p>
    );
  }
  return (
    <section
      className="palette-part-shelves"
      aria-label="Parts by category"
      data-part-shelves="ready"
    >
      <p className="palette-hint">
        {integer.format(library.parts)} parts in {library.shelves.length} Rebrickable categories,
        the most used first.
      </p>
      {library.shelves.map((shelf) => (
        <PartShelf
          key={shelf.group ?? ""}
          shelf={shelf}
          placer={placer}
          drag={drag}
          placement={placement}
          preferredColor={preferredColor}
          held={held}
          readOnly={readOnly}
        />
      ))}
    </section>
  );
}
