import {
  commandEnabled,
  commandSpec,
  newWorldName,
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
import { shortcutText } from "./keys.tsx";
import { Menu, type MenuItem } from "./menu.tsx";
import type { ModelFilePicker } from "./model-file-picker.tsx";
import { BLUEBRICK_FILE_ACCEPT, blueBrickFile, openBlueBrickFile } from "./model-files.ts";
import { useDialogFocus } from "./use-dialog-focus.ts";
import type { ShellSnapshot } from "./use-editor.ts";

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

export function exportWorldFile(editor: IEditor): void {
  void editor.exportWorld().then((exported) => {
    try {
      downloadBlob(
        exported.fileName,
        new Blob([exported.bytes.slice()], { type: "application/zip" }),
      );
    } catch (error) {
      exported.undelivered(error);
      return;
    }
    exported.delivered();
  });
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

function useStoredWorldCheck(editor: IEditor): void {
  useEffect(() => {
    const check = (): void => {
      void editor.keepStoredWorld();
    };
    document.addEventListener("visibilitychange", check);
    window.addEventListener("pagehide", check);
    return () => {
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("pagehide", check);
    };
  }, [editor]);
}

export function useFileCommands(
  editor: IEditor,
  snapshot: ShellSnapshot,
  starters: IStarterWorlds,
  picker: ModelFilePicker,
): FileCommands {
  const worldInput = useRef<HTMLInputElement>(null);
  const addInput = useRef<HTMLInputElement>(null);
  const [worlds, setWorlds] = useState<WorldsFocus | null>(null);
  useUnloadGuard(snapshot.unsavedEdits);
  useStoredWorldCheck(editor);
  const closeDialog = useCallback(() => setWorlds(null), []);

  const run = useCallback(
    (id: FileCommandId): void => {
      switch (id) {
        case "new-world":
          void editor.keepStoredWorld();
          setWorlds("new");
          return;
        case "open-world":
          void editor.keepStoredWorld();
          setWorlds("open");
          return;
        case "show-starters":
          starters.show();
          return;
        case "import-model":
          picker.pickModels();
          return;
        case "import-layout":
          picker.pickLayout();
          return;
        case "import-bluebrick":
          picker.pickBlueBrick();
          return;
        case "add-to-world":
          addInput.current?.click();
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
    [editor, starters, picker],
  );

  const onAdd = (event: ChangeEvent<HTMLInputElement>): void => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    void file
      .arrayBuffer()
      .then((buffer) => editor.addToWorld({ name: file.name, bytes: new Uint8Array(buffer) }))
      .finally(() => {
        input.value = "";
      });
  };

  const onImportWorld = (event: ChangeEvent<HTMLInputElement>): void => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    const map = blueBrickFile([file]);
    if (map) {
      void openBlueBrickFile(editor, map).finally(() => {
        input.value = "";
      });
      return;
    }
    const { storageError, placements, world } = editor.snapshot();
    if (
      storageError !== null &&
      placements > 0 &&
      !window.confirm(`Replace unsaved "${world?.name ?? ""}"?`)
    ) {
      input.value = "";
      return;
    }
    void file
      .arrayBuffer()
      .then((buffer) => editor.importWorld(new Uint8Array(buffer), file.name))
      .finally(() => {
        input.value = "";
      });
  };

  const elements = (
    <>
      <input
        ref={worldInput}
        className="world-import"
        type="file"
        accept={`.zip,application/zip,${BLUEBRICK_FILE_ACCEPT}`}
        aria-label="Import a .brr.zip world"
        onChange={onImportWorld}
      />
      <input
        ref={addInput}
        className="world-import"
        type="file"
        accept=".zip,application/zip"
        aria-label="Add a world or plan file to this world (.brr.zip, .brrplan.zip)"
        onChange={onAdd}
      />
      {worlds !== null && (
        <WorldsDialog editor={editor} snapshot={snapshot} focus={worlds} onClose={closeDialog} />
      )}
    </>
  );

  return { run, dialogOpen: worlds !== null, closeDialog, elements };
}

export function FileMenu({
  editor,
  play,
  onFileCommand,
  onShowcaseCommand,
}: {
  readonly editor: IEditor;
  readonly play: PlaySnapshot;
  readonly onFileCommand: (id: FileCommandId) => void;
  readonly onShowcaseCommand: (id: ShowcaseCommandId) => void;
}) {
  const item = (
    id: FileCommandId | ShowcaseCommandId,
    run: () => void,
    separatorBefore = false,
  ): MenuItem => ({
    action: id,
    label: commandSpec(id).title,
    ...(shortcutText(id) === "" ? {} : { shortcut: shortcutText(id) }),
    separatorBefore,
    disabled: !commandEnabled(id, editor.snapshot(), play),
    onSelect: run,
  });
  const file = (id: FileCommandId, separatorBefore = false): MenuItem =>
    item(id, () => onFileCommand(id), separatorBefore);
  const picture = (id: ShowcaseCommandId): MenuItem => item(id, () => onShowcaseCommand(id));
  return (
    <Menu
      label="File"
      items={[
        file("new-world"),
        file("open-world"),
        file("show-starters"),
        file("import-model", true),
        file("import-layout"),
        file("import-bluebrick"),
        file("add-to-world"),
        file("import-world"),
        file("export-world", true),
        picture("save-picture"),
        picture("save-picture-2x"),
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
  readonly snapshot: ShellSnapshot;
  readonly focus: WorldsFocus;
  readonly onClose: () => void;
}) {
  const titleId = useId();
  const dialog = useRef<HTMLElement>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const [name, setName] = useState("");
  useDialogFocus(dialog, focus === "new" ? nameField : null);
  const { world, worlds } = snapshot;
  const stored = snapshot.status === "ready" && world !== null && snapshot.storageError === null;
  const issue = editor.worldNameIssue(name);
  const onCreate = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (issue !== null) return;
    void editor.newWorld(name).then((created) => {
      if (created) onClose();
    });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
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
