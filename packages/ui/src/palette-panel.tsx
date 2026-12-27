import {
  createContext,
  memo,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { focusLayout } from "./use-editor-input.ts";
import {
  CATEGORY_LABEL,
  PALETTE_TABS,
  sizeText,
  tableDepthText,
  TRACK_BLUEPRINT_GROUP,
  TRACK_PIECE_GROUP,
  catalogItemOf,
  catalogView,
  colorDisplayName,
  itemCaption,
  type CatalogItemView,
  type CatalogRow,
  type EditorSnapshot,
  type HiddenThirdPartyMatches,
  type IEditor,
  type IPalette,
  type IPaletteDrag,
  type IPaletteMemory,
  type IPalettePrefetch,
  type OmrSetFilter,
  type OmrSetSearchView,
  type PaletteColorChoice,
  type PaletteEntry,
  type PaletteRow,
  type PaletteSection,
  type PaletteShelf,
  type PaletteTab,
  type PaletteTrackCategories,
  type SkippedCatalogModel,
  type TrackBrushChoice,
} from "@brr/client";
import type { IconName } from "./icons/glyphs.ts";
import { Icon } from "./icons/icon.tsx";
import { FirstChord } from "./keys.tsx";
import {
  BudgetBadge,
  RowBudgetBadge,
  costLabel,
  useBudgetCost,
  useBudgetShown,
} from "./library-budget.tsx";
import {
  LibraryPartRow,
  PartShelves,
  defaultColor,
  useLibraryPlacement,
} from "./library-part-results.tsx";
import { PartColor, SectionColor } from "./color-choice.tsx";
import { useSteadySpeech } from "./late-cue.ts";
import { PartColor, SectionColor } from "./color-choice.tsx";
import { NumberedCaption } from "./numbered-caption.tsx";
import { AssemblyRow, useAssemblyPlacement } from "./assembly-results.tsx";
import { OmrSetRow, useOmrPlacement } from "./omr-set-results.tsx";
import { PaletteDragSurface } from "./palette-drag-surface.tsx";
import { paletteDragProps } from "./palette-drag.ts";
import { radioTabIndex, stepRadio } from "./radio-keys.ts";
import { Thumbnail, ThumbnailsContext } from "./thumbnail.tsx";
import { usePaletteSearchSnapshot } from "./use-palette-search.ts";
import { useImportedRow } from "./use-imported-row.ts";
import { usePlacedModels } from "./use-editor.ts";

const PALETTE_LIST_ID = "palette-list";

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const RANKED_ROWS_SHOWN = 40;

const PALETTE_FIELDS = [
  "catalog",
  "activeItem",
  "mode",
  "status",
  "trackTools",
  "readOnly",
  "pendingItem",
  "allowThirdParty",
  "thirdPartyVendors",
  "thirdPartyRefusal",
  "loadingLibrary",
  "lastImport",
  "opening",
] as const satisfies ReadonlyArray<keyof EditorSnapshot>;

type PaletteSnapshot = Pick<EditorSnapshot, (typeof PALETTE_FIELDS)[number]>;

interface PaletteProps {
  readonly editor: IEditor;
  readonly snapshot: PaletteSnapshot;
  readonly placedModels: ReadonlyMap<string, number>;
  readonly drag: IPaletteDrag;
  readonly prefetch: IPalettePrefetch;
  readonly marked: string | null;
  readonly removable: () => ReadonlySet<string>;
}

interface PalettePanelProps {
  readonly editor: IEditor;
  readonly snapshot: PaletteSnapshot;
  readonly palette: IPalette;
}

function samePaletteInputs(before: PalettePanelProps, after: PalettePanelProps): boolean {
  return (Object.keys(after) as Array<keyof PalettePanelProps>).every((key) =>
    key === "snapshot"
      ? PALETTE_FIELDS.every((field) => before.snapshot[field] === after.snapshot[field])
      : before[key] === after[key],
  );
}

function choosePaletteItem(
  editor: IEditor,
  snapshot: PaletteSnapshot,
  item: CatalogItemView,
): void {
  editor.chooseItem(snapshot.activeItem === item.id && item.toggleable ? null : item.id);
}

function prefetchProps(prefetch: IPalettePrefetch, id: string) {
  return {
    onPointerEnter: () => prefetch.pointerEnter(id),
    onPointerLeave: () => prefetch.pointerLeave(),
    onFocus: () => prefetch.focus(id),
  };
}

interface Favorites {
  readonly keys: ReadonlySet<string>;
  readonly toggle: (entryKey: string) => void;
}

const FavoritesContext = createContext<Favorites>({ keys: new Set(), toggle: () => {} });

function FavoriteStar({ entryKey, title }: { readonly entryKey: string; readonly title: string }) {
  const favorites = useContext(FavoritesContext);
  const on = favorites.keys.has(entryKey);
  return (
    <button
      type="button"
      className="palette-star"
      data-favorite={entryKey}
      aria-pressed={on}
      aria-label={on ? `Remove ${title} from favourites` : `Add ${title} to favourites`}
      title={on ? "Remove from favourites" : "Add to favourites"}
      onClick={() => favorites.toggle(entryKey)}
    >
      <Icon name={on ? "favorite" : "favorite-off"} />
    </button>
  );
}

function Section({
  id,
  title,
  count,
  children,
}: {
  readonly id: string;
  readonly title: string;
  readonly count: string;
  readonly children: ReactNode;
}) {
  return (
    <details className="palette-section" data-section={id} open>
      <summary>
        <span>{title}</span>
        <span className="palette-count">{count}</span>
      </summary>
      {children}
    </details>
  );
}

function swatchTitle(item: CatalogItemView): string {
  if (!item.color) return item.label;
  const name = `${colorDisplayName(item.color.name)} (LDraw ${item.color.code})`;
  if (item.elements.length === 0) return name;
  return `${name}, LEGO element ${item.elements.join(" or ")}`;
}

function Swatches({
  entry,
  chosen,
  editor,
  snapshot,
  drag,
}: PaletteProps & {
  readonly entry: PaletteEntry;
  readonly chosen: CatalogItemView;
}) {
  const colored = entry.items.filter((item) => item.color !== null);
  const held = snapshot.activeItem === chosen.id;
  if (!chosen.color) return null;
  if (colored.length < 2) {
    return (
      <span className="color-choice part-color color-choice-fixed" title={swatchTitle(chosen)}>
        <span className="color-choice-swatch" style={{ background: chosen.color.rgb }} />
      </span>
    );
  }
  return (
    <PartColor title={entry.title} current={chosen.color} disabled={snapshot.readOnly} held={held}>
      {(menu) =>
        colored.map((item) => (
          <button
            key={item.id}
            type="button"
            className="palette-swatch"
            data-item={item.id}
            data-current-color={item.id === chosen.id}
            aria-pressed={snapshot.activeItem === item.id}
            aria-busy={snapshot.pendingItem === item.id}
            aria-label={item.label}
            title={swatchTitle(item)}
            style={{ background: item.color?.rgb ?? "transparent" }}
            disabled={snapshot.readOnly}
            popoverTarget={menu}
            popoverTargetAction="hide"
            onClick={() => choosePaletteItem(editor, snapshot, item)}
            {...paletteDragProps(drag, item)}
          >
            <PaletteDragSurface draggable={item.draggable} />
          </button>
        ))
      }
    </PartColor>
  );
}

function colorName(choices: ReadonlyArray<PaletteColorChoice>, code: number): string {
  const option = choices.find((c) => c.color.code === code);
  return option ? colorDisplayName(option.color.name) : `LDraw colour ${code}`;
}

export function titleWithoutSize({ title, size }: Pick<PaletteEntry, "title" | "size">): string {
  const [wide, deep] = size.split("×");
  if (wide === undefined || deep === undefined) return title;
  const either = `${wide}\\s+[x×]\\s+${deep}|${deep}\\s+[x×]\\s+${wide}`.replaceAll(".", "\\.");
  return title.replace(new RegExp(`\\s+(?:${either})(?![\\d.]|\\s+[x×])`, "u"), "");
}

function PaintedRow({
  row,
  showsColors,
  ...props
}: PaletteProps & { readonly row: PaletteRow; readonly showsColors: boolean }) {
  const { editor, snapshot, drag } = props;
  const { entry, chosen } = row;
  const shown = row.items.find((item) => item.id === snapshot.activeItem) ?? row.preview;
  const colors = showsColors && entry.items.length > 1 ? `${entry.items.length} colours` : null;
  const [label, setLabel] = useState<HTMLElement | null>(null);
  const cost = useBudgetCost(chosen?.id, useBudgetShown(label));
  const name = [
    [entry.size, entry.title].filter((part) => part !== "").join(" "),
    chosen?.color ? colorDisplayName(chosen.color.name) : null,
    colors,
    cost === null ? null : costLabel(cost),
  ]
    .filter((part) => part !== null)
    .join(", ");
  return (
    <li className="palette-row" data-group={entry.key} data-unavailable={chosen === undefined}>
      <Thumbnail item={shown} />
      <div className="palette-row-head">
        <button
          ref={setLabel}
          type="button"
          className="palette-row-label"
          data-item={chosen?.id}
          aria-label={name}
          disabled={!chosen || snapshot.readOnly}
          aria-pressed={chosen !== undefined && snapshot.activeItem === chosen.id}
          aria-busy={chosen !== undefined && snapshot.pendingItem === chosen.id}
          title={chosen ? `Place ${chosen.label}` : entry.title}
          onClick={() => chosen && choosePaletteItem(editor, snapshot, chosen)}
          {...(chosen ? paletteDragProps(drag, chosen) : {})}
        >
          <PaletteDragSurface draggable={chosen?.draggable} />
          <span className="palette-size">{entry.size}</span>
          <span className="palette-title">{titleWithoutSize(entry)}</span>
          {colors !== null && <span className="palette-row-colors">{colors}</span>}
          <RowBudgetBadge itemId={chosen?.id} cost={cost} />
        </button>
        {chosen && <Swatches {...props} entry={entry} chosen={chosen} />}
        <FavoriteStar entryKey={entry.key} title={entry.title} />
      </div>
    </li>
  );
}

function blueprintMeta(item: CatalogItemView): string {
  const depth = tableDepthText(item.size);
  return depth === "" ? "blueprint" : `${sizeText(item.size, "short")} · ${depth}`;
}

function itemMeta(item: CatalogItemView): string {
  if (item.group === TRACK_BLUEPRINT_GROUP) return blueprintMeta(item);
  const counted = `${integer.format(item.parts)} ${item.parts === 1 ? "part" : "parts"}`;
  const parts =
    item.customParts > 0 ? `${counted} (${integer.format(item.customParts)} custom)` : counted;
  const size = sizeText(item.size, "short");
  return size === "" ? parts : `${parts} · ${size}`;
}

function CustomBadge({ item }: { readonly item: CatalogItemView }) {
  if (item.customParts === 0) return null;
  return (
    <span
      className="part-badge"
      data-badge="custom"
      title={`${item.customParts} custom ${item.customParts === 1 ? "part" : "parts"} from your file`}
    >
      custom
    </span>
  );
}

function placedUnder(
  item: CatalogItemView,
  catalog: PaletteSnapshot["catalog"],
  placedModels: ReadonlyMap<string, number>,
): number {
  let placed = placedModels.get(item.id) ?? 0;
  for (const entry of catalog) {
    if (entry.id === item.id || catalogItemOf(entry) !== item.id) continue;
    placed += placedModels.get(entry.id) ?? 0;
  }
  return placed;
}

function ItemButton({
  item,
  editor,
  snapshot,
  placedModels,
  drag,
  prefetch,
  marked,
  removable,
}: PaletteProps & { readonly item: CatalogItemView }) {
  const placed = placedUnder(item, snapshot.catalog, placedModels);
  const star = <FavoriteStar entryKey={item.group} title={item.label} />;
  const meta = itemMeta(item);
  return (
    <li className="palette-item-row" data-just-imported={marked === item.id}>
      <Thumbnail item={item} />
      <button
        type="button"
        className="catalog-item"
        data-item={item.id}
        aria-pressed={snapshot.activeItem === item.id}
        aria-busy={snapshot.pendingItem === item.id}
        disabled={snapshot.readOnly}
        onClick={() => choosePaletteItem(editor, snapshot, item)}
        {...prefetchProps(prefetch, item.id)}
        {...paletteDragProps(drag, item)}
      >
        <PaletteDragSurface draggable={item?.draggable} />
        <span className="catalog-name">
          {item.label} <CustomBadge item={item} />
        </span>
        <span className="catalog-meta">
          {snapshot.pendingItem === item.id
            ? "loading…"
            : placed > 0
              ? `${meta} · ${integer.format(placed)} placed`
              : meta}
          <BudgetBadge itemId={item.id} />
        </span>
      </button>
      {placed === 0 && removable().has(item.id) ? (
        <span className="palette-item-side">
          <button
            type="button"
            className="palette-star"
            data-remove-model={item.id}
            aria-label={`Remove ${item.label} from Your models`}
            title="Remove from Your models"
            onClick={() => editor.removeFromLibrary(item.id)}
          >
            <Icon name="delete" />
          </button>
          {star}
        </span>
      ) : (
        star
      )}
    </li>
  );
}

function UnplaceableItem({ model: { item, reason } }: { readonly model: SkippedCatalogModel }) {
  return (
    <li className="palette-item-row" data-unplaceable={item.id}>
      <span className="palette-thumb palette-thumb-empty" aria-hidden="true" />
      <button type="button" className="catalog-item" disabled>
        <span className="catalog-name">{item.label}</span>
      </button>
      <span className="palette-item-side">
        <span className="part-badge" data-badge="not-placeable">
          not placeable
        </span>
        <FavoriteStar entryKey={item.group} title={item.label} />
      </span>
      <p className="palette-unplaceable-reason">{reason}</p>
    </li>
  );
}

function partsCount(count: number): string {
  return `${count} ${count === 1 ? "part" : "parts"}`;
}

function categoryMeta(choice: TrackBrushChoice): string {
  if (choice.pieces === 0) return "not in the catalog yet";
  return `${choice.pieces} ${choice.pieces === 1 ? "piece" : "pieces"}`;
}

function TrackCategories({
  track,
  editor,
  snapshot,
}: Pick<PaletteProps, "editor" | "snapshot"> & { readonly track: PaletteTrackCategories }) {
  return (
    <div
      className="palette-track-systems"
      role="radiogroup"
      aria-label="Track system"
      onKeyDown={stepRadio}
    >
      {track.brushes.map((choice, index) => (
        <button
          key={choice.brush}
          type="button"
          role="radio"
          className="palette-track-system"
          data-track-category={choice.brush}
          aria-checked={track.chosen?.brush === choice.brush}
          tabIndex={radioTabIndex(
            track.chosen?.brush === choice.brush,
            track.chosen === null,
            index,
          )}
          title={`${choice.label}: ${categoryMeta(choice)}`}
          onClick={() => editor.chooseTrackBrush(choice.brush)}
          disabled={snapshot.status !== "ready"}
        >
          <span
            className="palette-track-swatch"
            aria-hidden="true"
            style={{ background: choice.color?.rgb ?? "transparent" }}
          />
          {choice.label}
        </button>
      ))}
    </div>
  );
}

function TrackSection({
  section,
  editor,
  snapshot,
}: Pick<PaletteProps, "editor" | "snapshot"> & { readonly section: PaletteSection }) {
  const { rows, track } = section;
  const chosen = track?.chosen ?? null;
  const items = rows.flatMap((row) => row.items);
  const blueprints = items.filter((item) => item.group === TRACK_BLUEPRINT_GROUP);
  const pieces = items.filter((item) => item.group === TRACK_PIECE_GROUP);
  const tools = items.filter(
    (item) => item.group !== TRACK_PIECE_GROUP && item.group !== TRACK_BLUEPRINT_GROUP,
  );
  if (track !== null && chosen === null) {
    return (
      <Section id="track" title="Track" count={`${track.brushes.length} systems`}>
        <p className="palette-hint" data-track-category-prompt="">
          Pick a track system to see its blueprints and pieces
        </p>
        <TrackCategories key="systems" track={track} editor={editor} snapshot={snapshot} />
      </Section>
    );
  }
  return (
    <Section id="track" title="Track" count={`${pieces.length} pieces`}>
      {track && <TrackCategories key="systems" track={track} editor={editor} snapshot={snapshot} />}
      {(chosen === null || chosen.thirdPartyVendor !== null) && (
        <ThirdPartyToggle editor={editor} snapshot={snapshot} />
      )}
      {chosen !== null && pieces.length === 0 && (
        <p className="palette-hint" data-track-category-empty={chosen.brush}>
          {chosen.pieces === 0
            ? `No ${chosen.label} pieces are in the catalog yet`
            : `Turn on third-party track to place ${chosen.label} pieces`}
        </p>
      )}
      {tools.map((tool) => {
        const drawing = snapshot.activeItem === tool.id;
        const state = snapshot.trackTools.find((candidate) => candidate.item === tool.id);
        return (
          <button
            key={tool.id}
            type="button"
            className="palette-primary"
            data-item={tool.id}
            aria-pressed={drawing}
            disabled={snapshot.readOnly}
            title={tool.label}
            onClick={() => choosePaletteItem(editor, snapshot, tool)}
          >
            {tool.shortLabel} {state?.active === true && <FirstChord id="draw-track" />}
          </button>
        );
      })}
      {blueprints.length > 0 && (
        <section className="palette-track-group" aria-label="Track blueprints">
          <h3 className="palette-shelf-title">
            <span>Blueprints</span>
            <span className="palette-count">{blueprints.length}</span>
          </h3>
          <ul className="palette-blueprints">
            {blueprints.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  className="catalog-item"
                  data-item={item.id}
                  aria-pressed={snapshot.activeItem === item.id}
                  disabled={snapshot.readOnly}
                  title={item.label}
                  onClick={() => choosePaletteItem(editor, snapshot, item)}
                >
                  <Thumbnail item={item} />
                  <span className="catalog-name">{item.shortLabel}</span>
                  <span className="catalog-meta">
                    {blueprintMeta(item)}
                    <BudgetBadge itemId={item.id} />
                  </span>
                </button>
                <FavoriteStar entryKey={item.id} title={item.label} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {pieces.length > 0 && (
        <section className="palette-track-group" aria-label="Single track pieces">
          <h3 className="palette-shelf-title">
            <span>Pieces</span>
            <span className="palette-count">{pieces.length}</span>
          </h3>
          <ul className="palette-pieces">
            {pieces.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  className="catalog-item"
                  data-item={item.id}
                  aria-pressed={snapshot.activeItem === item.id}
                  onClick={() => choosePaletteItem(editor, snapshot, item)}
                >
                  <span className="catalog-name">
                    {item.label} <ThirdPartyBadge item={item} />
                  </span>
                  <span className="catalog-meta">
                    {sizeText(item.size, "short")}
                    <BudgetBadge itemId={item.id} />
                  </span>
                </button>
                <FavoriteStar entryKey={item.id} title={item.label} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </Section>
  );
}

function ThirdPartyToggle({ editor, snapshot }: Pick<PaletteProps, "editor" | "snapshot">) {
  if (snapshot.thirdPartyVendors.length === 0) return null;
  const vendors = snapshot.thirdPartyVendors.join(", ");
  return (
    <div className="palette-third-party">
      <label className="palette-toggle" title="Not LEGO parts">
        <input
          type="checkbox"
          data-third-party-toggle=""
          checked={snapshot.allowThirdParty}
          disabled={snapshot.readOnly}
          onChange={(event) => editor.setAllowThirdParty(event.currentTarget.checked)}
        />
        Third-party track ({vendors})
      </label>
      {snapshot.thirdPartyRefusal !== null && (
        <p className="palette-note" role="status" data-third-party-refusal="">
          {snapshot.thirdPartyRefusal}
        </p>
      )}
    </div>
  );
}

function HiddenThirdParty({
  matches,
  query,
  editor,
  snapshot,
}: Pick<PaletteProps, "editor" | "snapshot"> & {
  readonly matches: HiddenThirdPartyMatches;
  readonly query: string;
}) {
  const pieces = `${matches.count} third-party ${matches.count === 1 ? "piece" : "pieces"}`;
  return (
    <div className="palette-third-party" data-hidden-third-party={matches.count}>
      <p className="palette-note">
        {`${pieces} from ${matches.vendors.join(", ")} ${matches.count === 1 ? "matches" : "match"} “${query.trim()}”, hidden while this world leaves third-party track off`}
      </p>
      <ThirdPartyToggle editor={editor} snapshot={snapshot} />
    </div>
  );
}

function ThirdPartyBadge({ item }: { readonly item: CatalogItemView }) {
  if (item.thirdPartyVendor === undefined) return null;
  return (
    <span
      className="part-badge"
      data-badge="third-party"
      title={`${item.thirdPartyVendor}, not LEGO`}
    >
      third-party
    </span>
  );
}

function PaintedSection({
  section,
  color,
  onChooseColor,
  ...props
}: PaletteProps & {
  readonly section: PaletteSection & { readonly category: "baseplates" | "road" };
  readonly color: number | null;
  readonly onChooseColor: (code: number | null) => void;
}) {
  const { category, colors, rows, unmade } = section;
  const noun = category === "road" ? "road plates" : "baseplates";
  const row = (shown: PaletteRow) => (
    <PaintedRow
      key={shown.entry.key}
      {...props}
      row={shown}
      showsColors={colors.current === null}
    />
  );
  return (
    <Section
      id={category}
      title={CATEGORY_LABEL[category]}
      count={partsCount(rows.length + unmade.length)}
    >
      <SectionColor colors={colors} noun={noun} onChoose={onChooseColor} />
      {colors.current === null && color !== null && (
        <p className="palette-hint" data-not-offered={color}>
          Not made in this colour
        </p>
      )}
      <ul className="palette-rows">{rows.map((shown) => row(shown))}</ul>
      {colors.current !== null && unmade.length > 0 && (
        <details className="palette-unmade" data-unmade={unmade.length}>
          <summary>
            {unmade.length} more {unmade.length === 1 ? noun.replace(/s$/u, "") : noun} not made in{" "}
            {colorName(colors.choices, colors.current)}
          </summary>
          <ul className="palette-rows">{unmade.map((shown) => row(shown))}</ul>
        </details>
      )}
    </Section>
  );
}

function ShelfList({ shelf, ...props }: PaletteProps & { readonly shelf: PaletteShelf }) {
  const items = shelf.rows.flatMap((row) => row.items);
  const count = items.length + shelf.unplaceable.length;
  return (
    <section className="palette-shelf" data-shelf={shelf.shelf} aria-label={shelf.label}>
      <h3 className="palette-shelf-title">
        <span>{shelf.label}</span>
        <span className="palette-count">{count}</span>
      </h3>
      <ul>
        {items.map((item) => (
          <ItemButton key={item.id} {...props} item={item} />
        ))}
        {shelf.unplaceable.map((model) => (
          <UnplaceableItem key={model.item.id} model={model} />
        ))}
      </ul>
    </section>
  );
}

function CategorySection({
  section,
  color,
  onChooseColor,
  ...props
}: PaletteProps & {
  readonly section: PaletteSection;
  readonly color: number | null;
  readonly onChooseColor: (code: number | null) => void;
}) {
  const { editor, snapshot } = props;
  const { category } = section;
  switch (category) {
    case "track":
      return <TrackSection section={section} editor={editor} snapshot={snapshot} />;
    case "baseplates":
    case "road":
      return (
        <PaintedSection
          {...props}
          section={{ ...section, category }}
          color={color}
          onChooseColor={onChooseColor}
        />
      );
    case "sets": {
      const items = section.rows.flatMap((row) => row.items);
      return (
        <Section id={category} title={CATEGORY_LABEL[category]} count={`${items.length} sets`}>
          {section.shelves.map((shelf) => (
            <ShelfList key={shelf.shelf} {...props} shelf={shelf} />
          ))}
        </Section>
      );
    }
    default: {
      const unhandled: never = category;
      throw new Error(`unhandled palette category ${String(unhandled)}`);
    }
  }
}

function rowOfHit(row: PaletteRow | undefined): CatalogRow | undefined {
  return row === undefined
    ? undefined
    : { kind: "item", key: `item:${row.entry.key}`, quality: "exact", row };
}

function rowName(row: CatalogRow): string {
  switch (row.kind) {
    case "item":
      return row.row.entry.title;
    case "part":
      return `${row.hit.part.id} ${row.hit.part.title}`;
    case "assembly":
      return row.assembly.title;
    case "set":
      return `${row.set.number} ${row.set.name}`;
    case "unplaceable":
      return row.model.item.label;
    default: {
      const unhandled: never = row;
      throw new Error(`unhandled catalog row ${String(unhandled)}`);
    }
  }
}

function SearchSpeech({
  matches,
  next,
}: {
  readonly matches: number | null;
  readonly next: CatalogRow | undefined;
}) {
  const found = matches === null ? null : matchesText(matches);
  const spoken = useSteadySpeech(
    found !== null && next !== undefined ? `${found}. Enter picks ${rowName(next)}` : found,
  );
  return (
    <p className="visually-hidden" role="status" data-search-speech>
      {spoken}
    </p>
  );
}

function hitItemsText(row: PaletteRow): string {
  const colored = row.items.filter((item) => item.color !== null);
  if (colored.length === 0) return row.items[0] ? itemMeta(row.items[0]) : "";
  if (colored.length === row.entry.items.length) {
    return `${colored.length} ${colored.length === 1 ? "colour" : "colours"}`;
  }
  return `${colored.length} of ${row.entry.items.length} colours`;
}

function ResultRow({
  row,
  highlighted,
  showsCategory,
  ...props
}: PaletteProps & {
  readonly row: PaletteRow;
  readonly highlighted: boolean;
  readonly showsCategory: boolean;
}) {
  const { editor, snapshot, drag, prefetch, marked } = props;
  const rowRef = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (highlighted) rowRef.current?.scrollIntoView({ block: "nearest" });
  }, [highlighted]);
  const { entry, chosen } = row;
  return (
    <li
      ref={rowRef}
      className="palette-result"
      data-group={entry.key}
      data-highlighted={highlighted}
      data-just-imported={marked !== null && row.items.some(({ id }) => id === marked)}
    >
      <Thumbnail item={row.preview} />
      <button
        type="button"
        className="palette-result-main"
        {...(chosen ? prefetchProps(prefetch, chosen.id) : {})}
        aria-pressed={row.items.some((item) => item.id === snapshot.activeItem)}
        title={entry.title}
        onClick={() => chosen && choosePaletteItem(editor, snapshot, chosen)}
        {...(chosen ? paletteDragProps(drag, chosen) : {})}
      >
        <PaletteDragSurface draggable={chosen?.draggable} />
        <span className="palette-result-title">
          {entry.partNumber && <span className="palette-number">{entry.partNumber}</span>}
          {entry.partNumber ? entry.title.replace(`${entry.partNumber} `, "") : entry.title}
        </span>
        <span className="palette-result-meta">
          {showsCategory && <span className="palette-tag">{CATEGORY_LABEL[entry.category]}</span>}
          {row.trackBrush !== null && (
            <span className="palette-tag" data-track-brush-tag="">
              {row.trackBrush}
            </span>
          )}
          {chosen && <ThirdPartyBadge item={chosen} />}
          {chosen?.aliases.map((alias) => (
            <span key={alias} className="palette-alias" title="Rebrickable part number">
              {alias}
            </span>
          ))}
          {entry.size !== "" && entry.category !== "track" && <span>{entry.size}</span>}
          <span>
            {chosen?.color
              ? `${colorDisplayName(chosen.color.name)} · ${hitItemsText(row)}`
              : hitItemsText(row)}
          </span>
          <BudgetBadge itemId={chosen?.id} />
        </span>
      </button>
      <FavoriteStar entryKey={entry.key} title={entry.title} />
      {chosen && chosen.color !== null && <Swatches {...props} entry={entry} chosen={chosen} />}
    </li>
  );
}

const BROWSED_TABS = PALETTE_TABS.filter((option) => option !== "favorites");

const TAB_ICONS: Readonly<Record<PaletteTab, IconName>> = {
  all: "all",
  favorites: "favorite",
  track: "track-straight",
  baseplates: "baseplate",
  road: "road",
  sets: "set",
  parts: "part",
};

function tabName(tab: PaletteTab): string {
  if (tab === "all") return "All";
  if (tab === "favorites") return "Favourites";
  if (tab === "parts") return "Parts";
  return CATEGORY_LABEL[tab];
}

const RESULT_NOUN: Record<PaletteTab, string> = {
  all: "parts",
  favorites: "favourites",
  track: "track pieces",
  baseplates: "baseplates",
  road: "road plates",
  sets: "sets",
  parts: "parts",
};

const ELSEWHERE_ROWS_SHOWN = 3;
const SEARCH_PLACEHOLDER = "Search parts and sets";
const SEARCH_SYNTAX = '"phrase", -exclude, #number, colour';

function releaseSearch(search: HTMLInputElement): void {
  if (search.closest(".editor")?.getAttribute("data-drawer") === "library") {
    search.focus({ preventScroll: true });
    return;
  }
  focusLayout();
}

interface ElsewhereProps {
  readonly elsewhere: ReadonlyArray<PaletteTab>;
  readonly counts: ReadonlyMap<PaletteTab, number>;
  readonly onShow: (tab: PaletteTab) => void;
}

function matchesText(count: number): string {
  if (count === 0) return "no matches";
  return `${integer.format(count)} ${count === 1 ? "match" : "matches"}`;
}

function TabCount({ count }: { readonly count: number | undefined }) {
  if (count === undefined || count === 0) return null;
  return (
    <span className="palette-tab-count" data-count={count} aria-hidden="true">
      {compact.format(count)}
    </span>
  );
}

function ShowTabButtons({ elsewhere, counts, onShow }: ElsewhereProps) {
  return elsewhere.map((option) => (
    <button
      key={option}
      type="button"
      className="palette-tab"
      data-show-tab={option}
      title={`Show the matches on the ${tabName(option)} tab`}
      onClick={() => onShow(option)}
    >
      <Icon name={TAB_ICONS[option]} />
      {tabName(option)}
      <span className="visually-hidden">, {matchesText(counts.get(option) ?? 0)}</span>
      <TabCount count={counts.get(option)} />
    </button>
  ));
}

function NothingOnTab({
  tab,
  query,
  ...offered
}: ElsewhereProps & { readonly tab: PaletteTab; readonly query: string }) {
  return (
    <div className="palette-empty palette-nothing-on-tab" data-nothing-on-tab={tab}>
      <p>
        Nothing on the {tabName(tab)} tab matches “{query.trim()}”
      </p>
      {offered.elsewhere.length > 0 && (
        <div className="palette-elsewhere" role="group" aria-label="Tabs that match">
          <ShowTabButtons {...offered} />
        </div>
      )}
    </div>
  );
}

function AlsoOn(props: ElsewhereProps) {
  return (
    <div className="palette-also-on" role="group" aria-label="Also on" data-also-on="">
      <span className="palette-also-on-label">Also on:</span>
      <ShowTabButtons {...props} />
    </div>
  );
}

function themeName(theme: ReadonlyArray<string>): string {
  return theme.at(-1) ?? "";
}

function SetFilters({
  sets,
  filter,
  onChange,
}: {
  readonly sets: OmrSetSearchView;
  readonly filter: OmrSetFilter;
  readonly onChange: (filter: OmrSetFilter) => void;
}) {
  const [root, sub] = filter.theme;
  const count = (choice: { readonly sets: number; readonly modelled: number }): string =>
    integer.format(filter.modelledOnly ? choice.modelled : choice.sets);
  return (
    <div className="palette-set-filters" role="group" aria-label="Set filters">
      <label className="palette-toggle">
        <input
          type="checkbox"
          data-set-filter="modelled"
          checked={filter.modelledOnly}
          onChange={(event) => onChange({ ...filter, modelledOnly: event.currentTarget.checked })}
        />
        Has an LDraw model
      </label>
      <select
        data-set-filter="theme"
        aria-label="Theme"
        value={root ?? ""}
        onChange={(event) => {
          const chosen = event.currentTarget.value;
          onChange({ ...filter, theme: chosen === "" ? [] : [chosen] });
        }}
      >
        <option value="">
          All themes ({integer.format(filter.modelledOnly ? sets.modelled : sets.sets)})
        </option>
        {sets.themes.map((choice) => (
          <option key={themeName(choice.theme)} value={themeName(choice.theme)}>
            {themeName(choice.theme)} ({count(choice)})
          </option>
        ))}
      </select>
      {root !== undefined && sets.subthemes.length > 0 && (
        <select
          data-set-filter="subtheme"
          aria-label={`Part of ${root}`}
          value={sub ?? ""}
          onChange={(event) => {
            const chosen = event.currentTarget.value;
            onChange({ ...filter, theme: chosen === "" ? [root] : [root, chosen] });
          }}
        >
          <option value="">All of {root}</option>
          {sets.subthemes.map((choice) => (
            <option key={themeName(choice.theme)} value={themeName(choice.theme)}>
              {themeName(choice.theme)} ({count(choice)})
            </option>
          ))}
        </select>
      )}
    </div>
  );
}

function usePaletteMemory(memory: IPaletteMemory) {
  return useSyncExternalStore(
    (listener) => memory.subscribe(listener),
    () => memory.snapshot(),
  );
}

function RecentStrip({
  recents,
  held,
  onForget,
  editor,
  snapshot,
  drag,
}: PaletteProps & {
  readonly recents: ReadonlyArray<string>;
  readonly held: string | null;
  readonly onForget: () => void;
}) {
  const items = recents.flatMap(
    (id) => catalogView(snapshot.catalog, id, snapshot.activeItem) ?? [],
  );
  if (items.length === 0) return null;
  return (
    <div className="palette-recents" aria-label="Recently placed">
      <span className="palette-recents-label">Recent</span>
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          className="palette-recent"
          data-recent={item.id}
          aria-pressed={held === catalogItemOf(item)}
          title={item.label}
          onClick={() => choosePaletteItem(editor, snapshot, item)}
          {...paletteDragProps(drag, item)}
        >
          <PaletteDragSurface draggable={item?.draggable} />
          {item.color && <span className="palette-dot" style={{ background: item.color.rgb }} />}
          <NumberedCaption {...itemCaption(item)} />
        </button>
      ))}
      <button
        type="button"
        className="palette-recents-clear"
        title="Forget the recently placed items"
        onClick={onForget}
      >
        Clear
      </button>
    </div>
  );
}

export const PalettePanel = memo(function PalettePanel({
  editor,
  snapshot,
  palette,
}: PalettePanelProps) {
  const { search, memory, thumbnails, libraryPlacer } = palette;
  const placedModels = usePlacedModels(editor);
  const listRef = useRef<HTMLDivElement>(null);
  const marked = useImportedRow(snapshot.lastImport, listRef);
  let removableModels: ReadonlySet<string> | undefined;
  const props: PaletteProps = {
    editor,
    snapshot,
    placedModels,
    drag: palette.drag,
    prefetch: palette.prefetch,
    marked,
    removable: () => (removableModels ??= editor.removableModels()),
  };
  const {
    query,
    searching,
    tab,
    color,
    sections,
    hits,
    colors,
    unplaceable,
    counts,
    elsewhere,
    status,
    library,
    omrSets,
    ranked,
    elsewhereRows,
    closest,
    setFilter,
    partShelves,
    browsingSets,
    hiddenThirdParty,
  } = usePaletteSearchSnapshot(search);
  const partPlacement = useLibraryPlacement(libraryPlacer);
  const setPlacement = useOmrPlacement(palette.omrSetPlacer);
  const assemblyPlacement = useAssemblyPlacement(palette.assemblyPlacer);
  const [shown, setShown] = useState(RANKED_ROWS_SHOWN);
  const [highlight, setHighlight] = useState(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const remembered = usePaletteMemory(memory);
  const favorites = useMemo<Favorites>(
    () => ({
      keys: new Set(remembered.favorites),
      toggle: (entryKey) => memory.toggleFavorite(entryKey),
    }),
    [remembered.favorites, memory],
  );
  const listing = searching || tab === "favorites";
  const tabs = favorites.keys.size > 0 || tab === "favorites" ? PALETTE_TABS : BROWSED_TABS;
  const heldView =
    snapshot.activeItem === null
      ? undefined
      : snapshot.catalog.find((item) => item.id === snapshot.activeItem);
  const held = heldView === undefined ? null : catalogItemOf(heldView);
  const ranking = searching || browsingSets;
  const listedRows = ranking ? ranked.slice(0, shown) : [];
  const listedElsewhere = elsewhereRows.reduce<
    Array<{ tab: PaletteTab; offset: number; rows: ReadonlyArray<CatalogRow> }>
  >((groups, group) => {
    const previous = groups.at(-1);
    groups.push({
      tab: group.tab,
      offset: previous === undefined ? listedRows.length : previous.offset + previous.rows.length,
      rows: group.rows.slice(0, ELSEWHERE_ROWS_SHOWN),
    });
    return groups;
  }, []);
  const stillSearching =
    ranking && (library?.status === "loading" || omrSets?.status === "loading");
  const nothingFound = ranking && ranked.length === 0 && !stillSearching;
  const matchingRows = [...listedRows, ...listedElsewhere.flatMap((group) => group.rows)];
  const navigableRows = ranking ? [...matchingRows, ...closest] : [];
  const highlightable = ranking ? navigableRows.length : hits.length;
  const shownHighlight = Math.min(highlight, Math.max(highlightable - 1, 0));
  const offered = [...ranked, ...closest];
  const offersParts = offered.some((row) => row.kind === "part");
  useEffect(() => {
    if (!snapshot.readOnly && offersParts) libraryPlacer.warm();
  }, [libraryPlacer, snapshot.readOnly, offersParts]);
  const offersSets = offered.some((row) => row.kind === "set" && row.set.models.length > 0);
  useEffect(() => {
    if (!snapshot.readOnly && offersSets) palette.omrSetPlacer.warm();
  }, [palette.omrSetPlacer, snapshot.readOnly, offersSets]);

  const runRow = (row: CatalogRow | undefined): boolean => {
    if (row === undefined) return false;
    switch (row.kind) {
      case "item": {
        const item = row.row.chosen;
        if (!item) return false;
        choosePaletteItem(editor, snapshot, item);
        return true;
      }
      case "part": {
        const chosenColor = defaultColor(row.hit, color);
        if (!chosenColor || snapshot.readOnly) return false;
        void libraryPlacer.place(row.hit.part, chosenColor);
        return true;
      }
      case "assembly":
        if (snapshot.readOnly) return false;
        void palette.assemblyPlacer.place(row.assembly);
        return true;
      case "set": {
        const [main] = row.set.models;
        if (!main || snapshot.readOnly) return false;
        void palette.omrSetPlacer.place(row.set, main);
        return true;
      }
      case "unplaceable":
        return false;
      default: {
        const unhandled: never = row;
        throw new Error(`unhandled catalog row ${String(unhandled)}`);
      }
    }
  };

  const catalogRow = (row: CatalogRow, i: number, showsCategory: boolean) => {
    const highlighted = i === shownHighlight;
    switch (row.kind) {
      case "item":
        return (
          <ResultRow
            key={row.key}
            {...props}
            row={row.row}
            showsCategory={showsCategory}
            highlighted={highlighted}
          />
        );
      case "unplaceable":
        return <UnplaceableItem key={row.key} model={row.model} />;
      case "part":
        return (
          <LibraryPartRow
            key={row.key}
            hit={row.hit}
            placer={libraryPlacer}
            drag={palette.drag}
            placement={partPlacement}
            preferredColor={color}
            held={held}
            readOnly={snapshot.readOnly}
            highlighted={highlighted}
          />
        );
      case "assembly":
        return (
          <AssemblyRow
            key={row.key}
            assembly={row.assembly}
            placer={palette.assemblyPlacer}
            drag={palette.drag}
            placement={assemblyPlacement}
            held={held === row.assembly.item}
            readOnly={snapshot.readOnly}
            highlighted={highlighted}
          />
        );
      case "set":
        return (
          <OmrSetRow
            key={row.key}
            set={row.set}
            placer={palette.omrSetPlacer}
            drag={palette.drag}
            placement={setPlacement}
            editor={editor}
            readOnly={snapshot.readOnly}
            highlighted={highlighted}
          />
        );
      default: {
        const unhandled: never = row;
        throw new Error(`unhandled catalog row ${String(unhandled)}`);
      }
    }
  };

  const showFromTop = (): void => {
    setHighlight(0);
    setShown(RANKED_ROWS_SHOWN);
    listRef.current?.scrollTo({ top: 0 });
  };
  const setQuery = (next: string): void => {
    search.setQuery(next);
    showFromTop();
  };
  const showTab = (next: PaletteTab): void => {
    search.setTab(next);
    showFromTop();
  };

  const onSearchKey = (event: KeyboardEvent<HTMLInputElement>): void => {
    switch (event.key) {
      case "ArrowDown":
        setHighlight(Math.min(shownHighlight + 1, Math.max(highlightable - 1, 0)));
        break;
      case "ArrowUp":
        setHighlight(Math.max(shownHighlight - 1, 0));
        break;
      case "Enter": {
        const ran = ranking
          ? runRow(navigableRows[shownHighlight])
          : runRow(rowOfHit(hits[shownHighlight]));
        if (!ran) return;
        event.currentTarget.blur();
        break;
      }
      case "Escape":
        setQuery("");
        releaseSearch(event.currentTarget);
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  return (
    <FavoritesContext value={favorites}>
      <ThumbnailsContext value={snapshot.status === "ready" ? thumbnails : null}>
        <nav className="palette" aria-label="Parts and sets">
          <div className="palette-head">
            <h2>Library</h2>
            <div className="palette-search-field">
              <span className="palette-search-icon">
                <Icon name="find" />
              </span>
              <input
                type="search"
                className="palette-search"
                placeholder={SEARCH_PLACEHOLDER}
                title={SEARCH_SYNTAX}
                aria-label="Search parts and sets"
                aria-controls={PALETTE_LIST_ID}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={onSearchKey}
                ref={searchRef}
              />
              {query !== "" && (
                <button
                  type="button"
                  className="palette-search-clear"
                  aria-label="Clear the search"
                  title="Clear the search (Esc)"
                  onClick={() => {
                    setQuery("");
                    if (searchRef.current) releaseSearch(searchRef.current);
                  }}
                >
                  ×
                </button>
              )}
            </div>
            <SearchSpeech
              matches={searching && !stillSearching ? (counts.get(tab) ?? ranked.length) : null}
              next={navigableRows[shownHighlight]}
            />
            <div className="palette-tabs" role="tablist" aria-label="Categories">
              {tabs.map((option) => {
                const count = counts.get(option);
                const selected = tab === option;
                const name =
                  searching && count !== undefined
                    ? `${tabName(option)}, ${matchesText(count)}`
                    : tabName(option);
                return (
                  <button
                    key={option}
                    type="button"
                    role="tab"
                    className="palette-tab"
                    data-filter={option}
                    aria-selected={selected}
                    title={name}
                    onClick={() => showTab(option)}
                  >
                    <Icon name={TAB_ICONS[option]} />
                    <span className="visually-hidden">{name}</span>
                    {searching && selected && <TabCount count={count} />}
                    {searching && !selected && count !== undefined && count > 0 && (
                      <span className="palette-tab-dot" aria-hidden="true" />
                    )}
                  </button>
                );
              })}
            </div>
            {tab === "sets" && omrSets !== null && omrSets.status !== "off" && (
              <SetFilters
                sets={omrSets}
                filter={setFilter}
                onChange={(next) => {
                  search.setSetFilter(next);
                  showFromTop();
                }}
              />
            )}
            <RecentStrip
              {...props}
              recents={remembered.recents}
              held={held}
              onForget={() => memory.forgetRecents()}
            />
          </div>
          <div id={PALETTE_LIST_ID} className="palette-list" ref={listRef}>
            {snapshot.loadingLibrary !== null && (
              <p className="palette-hint" data-loading-library="">
                {`Loading Your models, ${snapshot.loadingLibrary.imported} of ${snapshot.loadingLibrary.models}`}
              </p>
            )}
            {tab === "sets" && !ranking && (omrSets?.sets ?? 0) > 0 && (
              <p className="palette-hint" data-browse-sets>
                Pick a theme or search to browse {integer.format(omrSets?.sets ?? 0)} more sets,{" "}
                {integer.format(omrSets?.modelled ?? 0)} of them with an LDraw model.
              </p>
            )}
            {ranking ? (
              <section
                className="palette-ranked"
                aria-label="Search results"
                data-library-status={library?.status ?? "off"}
                data-library-total={library?.total ?? 0}
                data-omr-status={omrSets?.status ?? "off"}
                data-omr-total={omrSets?.total ?? 0}
              >
                {nothingFound && tab !== "all" && (
                  <NothingOnTab
                    tab={tab}
                    query={query}
                    elsewhere={elsewhere}
                    counts={counts}
                    onShow={showTab}
                  />
                )}
                {!nothingFound && elsewhere.length > 0 && (
                  <AlsoOn elsewhere={elsewhere} counts={counts} onShow={showTab} />
                )}
                {(omrSets?.withoutModel ?? 0) > 0 && (
                  <p className="palette-hint" data-sets-without-model={omrSets?.withoutModel}>
                    {integer.format(omrSets?.withoutModel ?? 0)} more sets match but have no LDraw
                    model yet.{" "}
                    <button
                      type="button"
                      onClick={() => search.setSetFilter({ ...setFilter, modelledOnly: false })}
                    >
                      Show them
                    </button>
                  </p>
                )}
                {colors.choices.length > 0 && (
                  <SectionColor
                    colors={colors}
                    noun={RESULT_NOUN[tab]}
                    onChoose={(code) => search.chooseColor(code)}
                  />
                )}
                <ul
                  className="palette-results"
                  aria-label="Search results"
                  data-results={ranked.length}
                >
                  {listedRows.map((row, i) =>
                    catalogRow(row, i, tab === "all" || tab === "favorites"),
                  )}
                </ul>
                {elsewhereRows.length > 0 && (
                  <div className="palette-elsewhere-results" data-elsewhere-results="">
                    {listedElsewhere.map((group) =>
                      group.rows.length === 0 ? null : (
                        <section key={group.tab} data-elsewhere-tab={group.tab}>
                          <h3 className="palette-elsewhere-tab">
                            On the {tabName(group.tab)} tab
                            <TabCount count={counts.get(group.tab)} />
                          </h3>
                          <ul
                            className="palette-results"
                            aria-label={`Matches on the ${tabName(group.tab)} tab`}
                          >
                            {group.rows.map((row, i) => catalogRow(row, group.offset + i, false))}
                          </ul>
                        </section>
                      ),
                    )}
                  </div>
                )}
                {ranked.length > shown && (
                  <button
                    type="button"
                    className="palette-more-parts"
                    data-more-results={ranked.length - shown}
                    onClick={() => setShown(shown + RANKED_ROWS_SHOWN)}
                  >
                    Show {Math.min(RANKED_ROWS_SHOWN, ranked.length - shown)} more of{" "}
                    {integer.format(ranked.length - shown)}
                  </button>
                )}
                {stillSearching && (
                  <p className="palette-hint" data-searching>
                    Searching the parts library and sets…
                  </p>
                )}
                {library?.status === "unavailable" && (
                  <p
                    className="palette-hint"
                    role="status"
                    data-library-error
                    title={library.error ?? undefined}
                  >
                    Parts library unavailable
                  </p>
                )}
                {omrSets?.status === "unavailable" && (
                  <p className="palette-hint" role="status" data-omr-error>
                    The set list can't be loaded: {omrSets.error}
                  </p>
                )}
                {status === "offline" && (
                  <p className="palette-hint" data-search-offline>
                    Search offline
                  </p>
                )}
                {nothingFound && tab === "all" && (
                  <p className="palette-empty" data-no-results>
                    No matches
                  </p>
                )}
                {hiddenThirdParty !== null && (
                  <HiddenThirdParty
                    matches={hiddenThirdParty}
                    query={query}
                    editor={editor}
                    snapshot={snapshot}
                  />
                )}
                {closest.length > 0 && (
                  <section data-closest-matches={closest.length}>
                    <h3 className="palette-elsewhere-tab">Closest matches</h3>
                    <ul className="palette-results" aria-label="Closest matches">
                      {closest.map((row, i) =>
                        catalogRow(row, matchingRows.length + i, tab === "all"),
                      )}
                    </ul>
                  </section>
                )}
              </section>
            ) : listing ? (
              <>
                {colors.choices.length > 0 && (
                  <SectionColor
                    colors={colors}
                    noun={RESULT_NOUN[tab]}
                    onChoose={(code) => search.chooseColor(code)}
                  />
                )}
                <ul className="palette-results" aria-label="Favourites" data-results={hits.length}>
                  {hits.map((row, i) => (
                    <ResultRow
                      key={row.entry.key}
                      {...props}
                      row={row}
                      showsCategory
                      highlighted={i === shownHighlight}
                    />
                  ))}
                </ul>
                {unplaceable.length > 0 && (
                  <ul className="palette-results" aria-label="Not placeable">
                    {unplaceable.map((model) => (
                      <UnplaceableItem key={model.item.id} model={model} />
                    ))}
                  </ul>
                )}
                {hits.length === 0 && unplaceable.length === 0 && (
                  <p className="palette-empty" data-no-favorites>
                    No favourites
                  </p>
                )}
              </>
            ) : tab === "parts" && library !== null ? (
              <PartShelves
                library={library}
                shelves={partShelves}
                placer={libraryPlacer}
                drag={palette.drag}
                preferredColor={color}
                onChooseColor={(code) => search.chooseColor(code)}
                held={held}
                readOnly={snapshot.readOnly}
              />
            ) : (
              sections.map((section) => (
                <CategorySection
                  key={section.category}
                  {...props}
                  section={section}
                  color={color}
                  onChooseColor={(code) => search.chooseColor(code)}
                />
              ))
            )}
          </div>
        </nav>
      </ThumbnailsContext>
    </FavoritesContext>
  );
}, samePaletteInputs);
