import {
  colorDisplayName,
  libraryPartItem,
  producedColorChoices,
  type CatalogColorView,
  type ILibraryPartPlacer,
  type LibraryPartHit,
  type LibraryPartShelf,
  type LibraryPlacementView,
  type LibrarySearchView,
} from "@brr/client";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { PartColor, SectionColor } from "./color-choice.tsx";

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
  placement,
  preferredColor,
  held,
  readOnly,
  highlighted = false,
}: {
  readonly hit: Pick<LibraryPartHit, "part" | "colors">;
  readonly placer: ILibraryPartPlacer;
  readonly placement: LibraryPlacementView;
  readonly preferredColor: number | null;
  readonly held: string | null;
  readonly readOnly: boolean;
  readonly highlighted?: boolean;
}) {
  const { part } = hit;
  const chosen = defaultColor(hit, preferredColor);
  const busy = placement.pending !== null;
  const pendingHere = placement.pending?.part === part.id;
  const refused = placement.refused?.part === part.id ? placement.refused : null;
  const prepare = usePrepareOnHover(placer, part);
  const isHeld = (color: HitColor | undefined): boolean =>
    color !== undefined && held === libraryPartItem(part.id, color.code);
  const shown = chosen;
  const heldColor = part.colors.find(isHeld);
  const place = (color: HitColor | undefined): void => {
    if (color) void placer.place(part, color);
  };
  const rowRef = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (highlighted) rowRef.current?.scrollIntoView({ block: "nearest" });
  }, [highlighted]);
  return (
    <li
      ref={rowRef}
      className="palette-result library-part"
      data-library-part={part.id}
      data-library-held={heldColor ? `${part.id}@${heldColor.code}` : undefined}
      data-highlighted={highlighted}
      aria-selected={highlighted}
      role="option"
    >
      <button
        type="button"
        className="palette-result-main"
        disabled={readOnly || busy || chosen === undefined}
        aria-busy={pendingHere}
        aria-pressed={isHeld(chosen)}
        title={chosen ? `Place ${part.title} in ${colorDisplayName(chosen.name)}` : undefined}
        onClick={() => place(chosen)}
        {...(readOnly ? {} : prepare(chosen))}
      >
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
              : `${shown ? `${colorDisplayName(shown.name)} · ` : ""}${part.colors.length} ${part.colors.length === 1 ? "colour" : "colours"}`}
          </span>
        </span>
      </button>
      {shown &&
        (part.colors.length > 1 ? (
          <PartColor
            title={part.title}
            current={shown}
            disabled={readOnly || busy}
            held={isHeld(shown)}
          >
            {(menu) =>
              part.colors.map((color) => (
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
                  popoverTarget={menu}
                  popoverTargetAction="hide"
                  onClick={() => place(color)}
                  {...(readOnly ? {} : prepare(color))}
                />
              ))
            }
          </PartColor>
        ) : (
          <span
            className="color-choice part-color color-choice-fixed"
            title={colorDisplayName(shown.name)}
          >
            <span className="color-choice-swatch" style={{ background: shown.rgb }} />
          </span>
        ))}
      {refused && (
        <p
          className="palette-hint library-refused"
          data-library-refused={`${refused.part}@${refused.color}`}
        >
          {refused.transient ? "Couldn't load" : "Not placeable"}: {refused.reason}
        </p>
      )}
    </li>
  );
}

interface ShelfProps {
  readonly placer: ILibraryPartPlacer;
  readonly placement: LibraryPlacementView;
  readonly preferredColor: number | null;
  readonly onChooseColor: (code: number | null) => void;
  readonly held: string | null;
  readonly readOnly: boolean;
}

export function PartSectionColor({
  parts,
  current,
  noun = "parts",
  onChoose,
}: {
  readonly parts: ReadonlyArray<Iterable<CatalogColorView | null>>;
  readonly current: number | null;
  readonly noun?: string;
  readonly onChoose: (code: number | null) => void;
}) {
  const choices = useMemo(() => producedColorChoices(parts), [parts]);
  if (choices.length === 0) return null;
  const offered = choices.some((choice) => choice.color.code === current) ? current : null;
  return <SectionColor colors={{ choices, current: offered }} noun={noun} onChoose={onChoose} />;
}

function PartShelf({
  shelf,
  onChooseColor,
  ...props
}: ShelfProps & { readonly shelf: LibraryPartShelf }) {
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState(SHELF_ROWS_SHOWN);
  const { parts } = shelf;
  const more = Math.min(parts.length - shown, SHELF_ROWS_SHOWN);
  const shelfColors = useMemo(() => parts.map((part) => part.colors), [parts]);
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
        <PartSectionColor
          parts={shelfColors}
          current={props.preferredColor}
          onChoose={onChooseColor}
        />
      )}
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
  preferredColor,
  onChooseColor,
  held,
  readOnly,
}: {
  readonly library: LibrarySearchView;
  readonly placer: ILibraryPartPlacer;
  readonly preferredColor: number | null;
  readonly onChooseColor: (code: number | null) => void;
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
          placement={placement}
          preferredColor={preferredColor}
          onChooseColor={onChooseColor}
          held={held}
          readOnly={readOnly}
        />
      ))}
    </section>
  );
}
