import {
  commandEnabled,
  newWorldName,
  type EditorSnapshot,
  type FileCommandId,
  type IEditor,
  type IStarterWorlds,
  type PlaySnapshot,
  type ShowcaseCommandId,
} from "@brr/client";
import type { WorldIndexEntry } from "@brr/schema/world";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { downloadBlob } from "./download.ts";
import { keepTabInside } from "./keep-tab-inside.ts";
import { Menu, type MenuItem } from "./menu.tsx";
import { LAYOUT_FILE_ACCEPT, MODEL_FILE_ACCEPT, importModelFiles } from "./model-files.ts";

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

type WorldsFocus = "open" | "new";

export interface FileCommands {
  readonly run: (id: FileCommandId) => void;
  readonly dialogOpen: boolean;
  readonly closeDialog: () => void;
  readonly elements: ReactNode;
}

function plural(count: number, one: string, many: string): string {
  return `${integer.format(count)} ${count === 1 ? one : many}`;
}

function useUnloadGuard(unsavedEdits: boolean): void {
  useEffect(() => {
    if (!unsavedEdits) return;
    const onBeforeUnload = (event: BeforeUnloadEvent): void => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [unsavedEdits]);
}

export function exportWorldFile(editor: IEditor): void {
  void editor
    .exportWorld()
    .then(({ fileName, bytes }) =>
      downloadBlob(fileName, new Blob([bytes.slice()], { type: "application/zip" })),
    );
}

function clearAfter(input: HTMLInputElement, work: Promise<unknown>): void {
  void work.finally(() => {
    input.value = "";
  });
}

export function useFileCommands(
  editor: IEditor,
  snapshot: EditorSnapshot,
  starters: IStarterWorlds,
): FileCommands {
  const modelInput = useRef<HTMLInputElement>(null);
  const layoutInput = useRef<HTMLInputElement>(null);
  const worldInput = useRef<HTMLInputElement>(null);
  const [worlds, setWorlds] = useState<WorldsFocus | null>(null);
  useUnloadGuard(snapshot.unsavedEdits);
  const closeDialog = useCallback(() => setWorlds(null), []);

  const run = useCallback(
    (id: FileCommandId): void => {
      switch (id) {
        case "new-world":
          setWorlds("new");
          return;
        case "open-world":
          setWorlds("open");
          return;
        case "show-starters":
          starters.show();
          return;
        case "import-model":
          modelInput.current?.click();
          return;
        case "import-layout":
          layoutInput.current?.click();
          return;
        case "import-world":
          worldInput.current?.click();
          return;
        case "export-world":
          exportWorldFile(editor);
          return;
        default: {
          const unhandled: never = id;
          throw new Error(`unhandled file command ${String(unhandled)}`);
        }
      }
    },
    [editor, starters],
  );

  const onImportModel = (event: ChangeEvent<HTMLInputElement>): void => {
    const input = event.currentTarget;
    clearAfter(input, importModelFiles(editor, input.files ?? []));
  };

  const onImportLayout = (event: ChangeEvent<HTMLInputElement>): void => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    clearAfter(
      input,
      file
        .arrayBuffer()
        .then((buffer) =>
          editor.importLayoutFile({ name: file.name, bytes: new Uint8Array(buffer) }),
        ),
    );
  };

  const onImportWorld = (event: ChangeEvent<HTMLInputElement>): void => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    const { storageError, placements, world } = editor.snapshot();
    const replacesUnsaved = storageError !== null && placements > 0;
    if (replacesUnsaved && !window.confirm(`Replace unsaved "${world?.name ?? ""}"?`)) {
      input.value = "";
      return;
    }
    clearAfter(
      input,
      file.arrayBuffer().then((buffer) => editor.importWorld(new Uint8Array(buffer))),
    );
  };

  const elements = (
    <>
      <input
        ref={modelInput}
        className="file-input model-file-import"
        type="file"
        accept={MODEL_FILE_ACCEPT}
        multiple
        hidden
        aria-label="Import a model file (.io, .ldr, .mpd)"
        onChange={onImportModel}
      />
      <input
        ref={layoutInput}
        className="file-input layout-file-import"
        type="file"
        accept={LAYOUT_FILE_ACCEPT}
        hidden
        aria-label="Import an LDraw file's submodels as a layout (.ldr, .mpd)"
        onChange={onImportLayout}
      />
      <input
        ref={worldInput}
        className="file-input world-file-import"
        type="file"
        accept=".zip,application/zip"
        hidden
        aria-label="Import a .brr.zip world"
        onChange={onImportWorld}
      />
      {worlds !== null && (
        <WorldsDialog editor={editor} snapshot={snapshot} focus={worlds} onClose={closeDialog} />
      )}
    </>
  );

  return { run, dialogOpen: worlds !== null, closeDialog, elements };
}

export function FileMenu({
  snapshot,
  play,
  onFileCommand,
  onShowcaseCommand,
}: {
  readonly snapshot: EditorSnapshot;
  readonly play: PlaySnapshot;
  readonly onFileCommand: (id: FileCommandId) => void;
  readonly onShowcaseCommand: (id: ShowcaseCommandId) => void;
}) {
  const file = (id: FileCommandId, label: string, separatorBefore = false): MenuItem => ({
    action: id,
    label,
    separatorBefore,
    disabled: !commandEnabled(id, snapshot, play),
    onSelect: () => onFileCommand(id),
  });
  const picture = (id: ShowcaseCommandId, label: string, separatorBefore = false): MenuItem => ({
    action: id,
    label,
    separatorBefore,
    disabled: !commandEnabled(id, snapshot, play),
    onSelect: () => onShowcaseCommand(id),
  });
  return (
    <Menu
      label="File"
      items={[
        file("new-world", "New world…"),
        file("open-world", "Open…"),
        file("show-starters", "Starter worlds…"),
        file("import-model", "Import model…", true),
        file("import-layout", "Import as layout…"),
        file("import-world", "Import world (.brr.zip)…"),
        file("export-world", "Export world (.brr.zip)", true),
        picture("save-picture", "Save picture"),
        picture("save-picture-2x", "Save picture at 2×"),
      ]}
    />
  );
}

function WorldRow({
  editor,
  item,
  current,
  disabled,
  onOpened,
}: {
  readonly editor: IEditor;
  readonly item: WorldIndexEntry;
  readonly current: boolean;
  readonly disabled: boolean;
  readonly onOpened: () => void;
}) {
  const onDelete = (): void => {
    if (window.confirm(`Delete "${item.name}"?`)) void editor.deleteWorld(item.id);
  };
  return (
    <li className="world-row" data-world-row={item.id} data-current={current || undefined}>
      <span className="world-row-name">{item.name}</span>
      <span className="world-row-meta">
        {current ? "Open now" : plural(item.placements, "placement", "placements")}
      </span>
      {current ? (
        <span />
      ) : (
        <button
          type="button"
          disabled={disabled}
          onClick={() =>
            void editor.openWorld(item.id).then((opened) => {
              if (opened) onOpened();
            })
          }
        >
          Open
        </button>
      )}
      <button type="button" disabled={disabled} onClick={onDelete}>
        Delete
      </button>
    </li>
  );
}

function WorldsDialog({
  editor,
  snapshot,
  focus,
  onClose,
}: {
  readonly editor: IEditor;
  readonly snapshot: EditorSnapshot;
  readonly focus: WorldsFocus;
  readonly onClose: () => void;
}) {
  const titleId = useId();
  const dialog = useRef<HTMLElement>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const [name, setName] = useState("");
  const { world, worlds } = snapshot;
  const ready = snapshot.status === "ready" && world !== null;
  const stored = ready && snapshot.storageError === null;
  const issue = editor.worldNameIssue(name);
  useEffect(() => {
    if (focus === "new") nameField.current?.focus();
    else dialog.current?.focus();
  }, [focus]);
  const onCreate = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (issue !== null) return;
    void editor.newWorld(name).then((created) => {
      if (created) onClose();
    });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    keepTabInside(event);
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    onClose();
  };
  return (
    <div
      className="overlay"
      onPointerDown={(event) => event.target === event.currentTarget && onClose()}
    >
      <section
        ref={dialog}
        className="worlds-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        <header className="dialog-head">
          <h2 id={titleId}>Worlds</h2>
          <button type="button" className="overlay-close" onClick={onClose}>
            Close <kbd>Esc</kbd>
          </button>
        </header>
        <ul className="world-list" aria-label="Saved worlds">
          {worlds.map((item) => (
            <WorldRow
              key={item.id}
              editor={editor}
              item={item}
              current={item.id === world?.id}
              disabled={!stored}
              onOpened={onClose}
            />
          ))}
        </ul>
        <form className="world-new" onSubmit={onCreate}>
          <label className="world-new-label" htmlFor={`${titleId}-name`}>
            New world
          </label>
          <input
            ref={nameField}
            id={`${titleId}-name`}
            type="text"
            value={name}
            maxLength={editor.worldNameMaxLength}
            placeholder={newWorldName("", worlds)}
            aria-invalid={issue !== null}
            disabled={!stored}
            onChange={(event) => setName(event.currentTarget.value)}
          />
          <button type="submit" className="button-primary" disabled={!stored || issue !== null}>
            Create
          </button>
          {issue !== null && <p className="world-name-issue">The name {issue}.</p>}
        </form>
      </section>
    </div>
  );
}
