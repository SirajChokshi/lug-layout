import {
  commandActive,
  commandEnabled,
  isShellCommand,
  sizeText,
  TRACK_BLUEPRINT_GROUP,
  tableDepthText,
  type CatalogItemView,
  type CommandGroup,
  type EditorSnapshot,
  type ICommandPaletteSearch,
  type IEditor,
  type IInputController,
  type ILibraryPartPlacer,
  type LibraryPartHit,
  type ITrainPlay,
  type PaletteResult,
  type CatalogKind,
  type ItemResult,
  type PlacedResult,
  type ShellCommandId,
  YOUR_MODELS,
} from "@brr/client";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { IconName } from "./icons/glyphs.ts";
import { commandLabel } from "./command-menus.tsx";
import { Icon } from "./icons/icon.tsx";
import { CommandKeys } from "./keys.tsx";
import { useCommandPaletteSnapshot } from "./use-command-palette-search.ts";
import { useDialogFocus } from "./use-dialog-focus.ts";
import { usePlaySnapshot } from "./use-play.ts";

interface CommandPaletteProps {
  readonly editor: IEditor;
  readonly input: IInputController;
  readonly play: ITrainPlay;
  readonly search: ICommandPaletteSearch;
  readonly placer: ILibraryPartPlacer;
  readonly snapshot: EditorSnapshot;
  readonly showcaseOn: boolean;
  readonly dev: boolean;
  readonly onClose: () => void;
  readonly onShellCommand: (id: ShellCommandId) => void;
}

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

const KIND_LABELS: Readonly<Record<CatalogKind, string>> = {
  baseplate: "Baseplate",
  "road-plate": "Road",
  model: "Set",
  part: "Part",
  track: "Track",
};

const KIND_ICONS: Readonly<Record<CatalogKind, IconName>> = {
  baseplate: "baseplate",
  "road-plate": "road",
  model: "set",
  part: "part",
  track: "track-straight",
};

const GROUP_ICONS: Readonly<Record<CommandGroup, IconName>> = {
  File: "world",
  Tools: "select",
  Edit: "rotate",
  View: "view-3d",
  Play: "train",
  Help: "keyboard",
};

function displayName(text: string): string {
  return text.replaceAll("_", " ");
}

function kindLabel(item: CatalogItemView, kind: CatalogKind): string {
  return item.shelf?.id === YOUR_MODELS.id ? YOUR_MODELS.label : KIND_LABELS[kind];
}

function resultKey(result: PaletteResult): string {
  switch (result.kind) {
    case "item":
      return `item:${result.item.id}`;
    case "part":
      return `part:${result.hit.part.id}`;
    case "placed":
      return `placed:${result.key.chunkKey}:${result.key.slot}`;
    case "command":
      return `command:${result.spec.id}`;
    default: {
      const unhandled: never = result;
      throw new Error(`unhandled palette result ${String(unhandled)}`);
    }
  }
}

function PartRow({ hit, recent }: { readonly hit: LibraryPartHit; readonly recent: boolean }) {
  const [color] = hit.colors;
  const colours = `${hit.colors.length} ${hit.colors.length === 1 ? "colour" : "colours"}`;
  return (
    <>
      <span
        className="cmdk-glyph swatch"
        style={color ? { background: color.rgb } : undefined}
        aria-hidden="true"
      />
      <span className="cmdk-result-text">
        <span className="cmdk-result-title">
          {hit.part.id} {hit.part.title}
        </span>
        <span className="cmdk-result-meta">
          Part · {hit.part.group ?? hit.part.category} · {colours}
        </span>
      </span>
      <span className="cmdk-result-side">{recent && <span className="tag">Recent</span>}</span>
    </>
  );
}

function ItemMeta({ item, kind }: { readonly item: CatalogItemView; readonly kind: CatalogKind }) {
  const parts = `${integer.format(item.parts)} ${item.parts === 1 ? "part" : "parts"}`;
  return (
    <span className="cmdk-result-meta">
      {[
        kindLabel(item, kind),
        sizeText(item.size, "short"),
        item.group === TRACK_BLUEPRINT_GROUP ? tableDepthText(item.size) : "",
        parts,
      ]
        .filter((text) => text !== "")
        .join(" · ")}
    </span>
  );
}

function ItemRow({ result }: { readonly result: ItemResult }) {
  const { item, catalogKind, recent } = result;
  return (
    <>
      <span
        className={item.color ? "cmdk-glyph swatch" : "cmdk-glyph"}
        style={item.color ? { background: item.color.rgb } : undefined}
        aria-hidden="true"
      >
        {item.color ? null : <Icon name={KIND_ICONS[catalogKind]} />}
      </span>
      <span className="cmdk-result-text">
        <span className="cmdk-result-title">{displayName(item.label)}</span>
        <ItemMeta item={item} kind={catalogKind} />
      </span>
      <span className="cmdk-result-side">{recent && <span className="tag">Recent</span>}</span>
    </>
  );
}

function PlacedRow({ result }: { readonly result: PlacedResult }) {
  return (
    <>
      <span className="cmdk-glyph" aria-hidden="true">
        <Icon name="focus" />
      </span>
      <span className="cmdk-result-text">
        <span className="cmdk-result-title">{displayName(result.label)}</span>
        <ItemMeta item={result.item} kind={result.catalogKind} />
      </span>
      <span className="cmdk-result-side" />
    </>
  );
}

function ResultRow({
  result,
  snapshot,
  showcaseOn,
}: {
  readonly result: PaletteResult;
  readonly snapshot: EditorSnapshot;
  readonly showcaseOn: boolean;
}) {
  switch (result.kind) {
    case "item":
      return <ItemRow result={result} />;
    case "part":
      return <PartRow hit={result.hit} recent={result.recent} />;
    case "placed":
      return <PlacedRow result={result} />;
    case "command":
      return <CommandRow result={result} snapshot={snapshot} showcaseOn={showcaseOn} />;
    default: {
      const unhandled: never = result;
      throw new Error(`unhandled palette result ${String(unhandled)}`);
    }
  }
}

function CommandRow({
  result,
  snapshot,
  showcaseOn,
}: {
  readonly result: Extract<PaletteResult, { kind: "command" }>;
  readonly snapshot: EditorSnapshot;
  readonly showcaseOn: boolean;
}) {
  const { spec, enabled } = result;
  const on = spec.id === "toggle-showcase" ? showcaseOn : commandActive(spec.id, snapshot);
  return (
    <>
      <span className="cmdk-glyph" aria-hidden="true">
        <Icon name={GROUP_ICONS[spec.group]} />
      </span>
      <span className="cmdk-result-text">
        <span className="cmdk-result-title">{commandLabel(spec.id, snapshot.history)}</span>
        <span className="cmdk-result-meta">
          {spec.group}
          {on ? " · on" : ""}
          {enabled ? "" : " · not available right now"}
        </span>
      </span>
      <span className="cmdk-result-side">
        <CommandKeys id={spec.id} />
      </span>
    </>
  );
}

export function CommandPalette({
  editor,
  input,
  play,
  search,
  placer,
  snapshot,
  showcaseOn,
  dev,
  onClose,
  onShellCommand,
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);
  const dialogRef = useRef<HTMLElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  useDialogFocus(dialogRef, inputRef);
  const playSnapshot = usePlaySnapshot(play);
  const { find } = useCommandPaletteSnapshot(search);
  const results = useMemo(
    () =>
      find(query, (id) => commandEnabled(id, snapshot, playSnapshot, showcaseOn)).filter(
        (result) => dev || result.kind !== "command" || result.spec.dev !== true,
      ),
    [find, query, snapshot, playSnapshot, showcaseOn, dev],
  );
  const active = Math.min(cursor, Math.max(results.length - 1, 0));

  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>(`[data-index="${active}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const run = (result: PaletteResult | undefined, eventTimeMs: number): void => {
    if (!result) return;
    if (result.kind === "item") {
      if (showcaseOn) input.run("leave-showcase", eventTimeMs);
      editor.chooseItem(result.item.id);
      onClose();
      return;
    }
    if (result.kind === "part") {
      const [color] = result.hit.colors;
      if (!color || snapshot.readOnly) return;
      if (showcaseOn) input.run("leave-showcase", eventTimeMs);
      void placer.place(result.hit.part, color);
      onClose();
      return;
    }
    if (result.kind === "placed") {
      onClose();
      input.pickPlacement(result.key);
      return;
    }
    if (!result.enabled) return;
    const { id } = result.spec;
    if (isShellCommand(id)) {
      onShellCommand(id);
      return;
    }
    onClose();
    input.run(id, eventTimeMs);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    const count = results.length;
    switch (event.key) {
      case "ArrowDown":
        setCursor(count === 0 ? 0 : (active + 1) % count);
        break;
      case "ArrowUp":
        setCursor(count === 0 ? 0 : (active - 1 + count) % count);
        break;
      case "Enter":
        run(results[active], event.timeStamp);
        break;
      case "Escape":
        onClose();
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  return (
    <div
      className="overlay cmdk-overlay"
      onPointerDown={(event) => event.target === event.currentTarget && onClose()}
    >
      <section
        ref={dialogRef}
        className="cmdk"
        role="dialog"
        aria-modal="true"
        aria-label="Find"
        tabIndex={-1}
      >
        <input
          ref={inputRef}
          type="search"
          role="combobox"
          aria-expanded={results.length > 0}
          aria-autocomplete="list"
          className="cmdk-input"
          placeholder="Find a part or command"
          aria-label="Find a part or command"
          aria-controls="cmdk-results"
          aria-activedescendant={results.length > 0 ? `cmdk-result-${active}` : undefined}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            search.search(event.target.value);
            setCursor(0);
          }}
          onKeyDown={onKeyDown}
        />
        <ul
          ref={listRef}
          id="cmdk-results"
          className="cmdk-results"
          role="listbox"
          aria-label="Matches"
          hidden={results.length === 0}
          data-results={results.length}
        >
          {results.map((result, index) => (
            <li
              key={resultKey(result)}
              id={`cmdk-result-${index}`}
              data-index={index}
              data-result={resultKey(result)}
              role="option"
              aria-selected={index === active}
              aria-disabled={result.kind === "command" && !result.enabled}
              className="cmdk-result"
              onPointerMove={() => index !== active && setCursor(index)}
              onClick={(event) => run(result, event.timeStamp)}
            >
              <ResultRow result={result} snapshot={snapshot} showcaseOn={showcaseOn} />
            </li>
          ))}
        </ul>
        <p className="cmdk-empty" role="status">
          {results.length === 0 && `Nothing matches “${query}”.`}
        </p>
        <div className="cmdk-footer">
          <span>
            <kbd>↑</kbd> <kbd>↓</kbd> move
          </span>
          <span>
            <kbd>Enter</kbd> choose
          </span>
          <span>
            <kbd>Esc</kbd> close
          </span>
        </div>
      </section>
    </div>
  );
}
