import type { CatalogItemView, ClubItem, IClubLibrary, IEditor } from "@brr/client";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Thumbnail } from "./thumbnail.tsx";
import type { ShellSnapshot } from "./use-editor.ts";

const IMPORT_PREFIX = "import:";

function foldersOf(items: ReadonlyArray<ClubItem>): ReadonlyArray<readonly [string, ClubItem[]]> {
  const folders = new Map<string, ClubItem[]>();
  for (const item of items) {
    const listed = folders.get(item.folder);
    if (listed === undefined) folders.set(item.folder, [item]);
    else listed.push(item);
  }
  return [...folders];
}

function metaOf(item: ClubItem, catalogued: CatalogItemView | undefined): string {
  const facts = [
    item.kind === "kit" ? "Kit" : null,
    catalogued === undefined ? null : `${String(catalogued.parts)} parts`,
    item.author,
    item.updated ? "Updated" : null,
  ];
  return facts.filter((fact) => fact !== null).join(" · ");
}

function ClubRow({
  item,
  editor,
  club,
  snapshot,
}: {
  readonly item: ClubItem;
  readonly editor: IEditor;
  readonly club: IClubLibrary;
  readonly snapshot: ShellSnapshot;
}) {
  const id = `${IMPORT_PREFIX}${item.sha256}`;
  const catalogued =
    item.kind === "model" ? snapshot.catalog.find((known) => known.id === id) : undefined;
  const earlier = item.earlier
    .map((sha) => `${IMPORT_PREFIX}${sha}`)
    .filter((old) => snapshot.catalog.some((known) => known.id === old));
  const hold = async (): Promise<string | null> => {
    const picked = await club.pick(item.path);
    if (picked === null) return null;
    if (picked.kind === "kit") {
      await editor.addToWorld({ name: picked.name, bytes: picked.bytes });
      return null;
    }
    const imported = await editor.importModelFiles([
      { name: picked.name, read: () => Promise.resolve(picked.bytes) },
    ]);
    return imported.offered > 0 ? id : null;
  };
  const update = async (timeMs: number): Promise<void> => {
    const fresh = await hold();
    if (fresh === null) return;
    for (const old of earlier) editor.replaceCopiesWith(old, fresh, timeMs);
  };
  return (
    <li className="club-row" data-club-path={item.path}>
      {catalogued === undefined ? null : <Thumbnail item={catalogued} />}
      <button
        type="button"
        className="palette-kit"
        data-club-item={item.kind}
        aria-pressed={item.kind === "model" && snapshot.activeItem === id}
        disabled={snapshot.readOnly}
        title={item.path}
        onClick={() => void hold()}
      >
        <span className="palette-kit-name">{item.name}</span>
        <span className="palette-kit-meta">{metaOf(item, catalogued)}</span>
      </button>
      {earlier.length > 0 && (
        <button
          type="button"
          data-action="update-club-copies"
          disabled={snapshot.readOnly}
          title={`Replace the placed copies of the earlier ${item.name}`}
          onClick={(event) => void update(event.timeStamp)}
        >
          Update copies
        </button>
      )}
    </li>
  );
}

export function ClubLibrary({
  editor,
  club,
  snapshot,
  onOpen,
}: {
  readonly editor: IEditor;
  readonly club: IClubLibrary;
  readonly snapshot: ShellSnapshot;
  readonly onOpen: () => void;
}) {
  useEffect(() => {
    void club.load();
  }, [club]);
  const view = useSyncExternalStore(
    (listener) => club.subscribe(listener),
    () => club.view(),
  );
  const [query, setQuery] = useState("");
  if (view.folder === null) {
    return view.problem === null ? null : (
      <p className="palette-note club-problem" role="status">
        {view.problem}
      </p>
    );
  }
  const words = query.trim().toLowerCase();
  const shown = view.items.filter((item) =>
    `${item.path} ${item.author ?? ""}`.toLowerCase().includes(words),
  );
  return (
    <details className="kit-library club-library" aria-label="Club" open>
      <summary>
        <span>Club</span>
        <span className="club-folder">{view.folder}</span>
        <span className="palette-count">{view.items.length}</span>
      </summary>
      <div className="club-actions">
        <input
          type="search"
          aria-label="Find in the club library"
          placeholder="Find in club"
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
        />
        <button type="button" data-action="open-club-folder" onClick={onOpen}>
          Read again
        </button>
        <button
          type="button"
          aria-label={`Close ${view.folder}`}
          title="Close the club library"
          onClick={() => void club.close()}
        >
          ×
        </button>
      </div>
      {view.problem !== null && (
        <p className="palette-note club-problem" role="status">
          {view.problem}
        </p>
      )}
      {foldersOf(shown).map(([folder, items]) => (
        <div key={folder} className="kit-shelf">
          {folder === "" ? null : <h3>{folder}</h3>}
          <ul>
            {items.map((item) => (
              <ClubRow
                key={item.path}
                item={item}
                editor={editor}
                club={club}
                snapshot={snapshot}
              />
            ))}
          </ul>
        </div>
      ))}
    </details>
  );
}
