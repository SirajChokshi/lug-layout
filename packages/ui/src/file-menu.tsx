import {
  newWorldName,
  type FileCommandId,
  type IEditor,
  type IStarterWorlds,
  type ReportedWorldExport,
} from "@brr/client";
import type { WorldIndexEntry, WorldVersionEntry } from "@brr/schema/world";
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
import type { ModelFilePicker } from "./model-file-picker.tsx";
import { BLUEBRICK_FILE_ACCEPT, blueBrickFile, openBlueBrickFile } from "./model-files.ts";
import { useDialogFocus } from "./use-dialog-focus.ts";
import type { ShellSnapshot } from "./use-editor.ts";

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

type WorldsFocus = "open" | "new";

const savedAt = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" });

export interface FileCommands {
  readonly run: (id: FileCommandId) => void;
  readonly dialogOpen: boolean;
  readonly closeDialog: () => void;
  readonly elements: ReactNode;
}

function plural(count: number, one: string, many: string): string {
  return `${integer.format(count)} ${count === 1 ? one : many}`;
}

export function contentsText({
  placements,
  track,
}: Pick<WorldIndexEntry, "placements" | "track">): string {
  const placed = plural(placements, "placement", "placements");
  return track > 0 ? `${placed} · ${plural(track, "track piece", "track pieces")}` : placed;
}

function deliverExport(exported: ReportedWorldExport): void {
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
}

export function exportWorldFile(editor: IEditor): void {
  void editor.exportWorld().then(deliverExport, () => undefined);
}

export function exportLdrawFile(editor: IEditor): void {
  void editor
    .exportLdraw()
    .then((exported) => {
      try {
        downloadBlob(exported.fileName, new Blob([exported.bytes.slice()], { type: "text/plain" }));
      } catch (error) {
        editor.ldrawExported({
          fileName: exported.fileName,
          failure: `the download failed: ${error instanceof Error ? error.message : String(error)}`,
        });
      }
    })
    .catch(() => undefined);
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
  const [versions, setVersions] = useState(false);
  useUnloadGuard(snapshot.unsavedEdits);
  useStoredWorldCheck(editor);
  const closeDialog = useCallback(() => {
    setWorlds(null);
    setVersions(false);
  }, []);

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
        case "world-versions":
          void editor.keepStoredWorld();
          setVersions(true);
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
        case "export-ldraw":
          exportLdrawFile(editor);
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
      {versions && <VersionsDialog editor={editor} snapshot={snapshot} onClose={closeDialog} />}
    </>
  );

  return { run, dialogOpen: worlds !== null || versions, closeDialog, elements };
}

function WorldRow({
  editor,
  item,
  current,
  disabled,
  onOpened,
  onDeleted,
}: {
  readonly editor: IEditor;
  readonly item: WorldIndexEntry;
  readonly current: boolean;
  readonly disabled: boolean;
  readonly onOpened: () => void;
  readonly onDeleted: () => void;
}) {
  const onDelete = (): void => {
    if (window.confirm(`Delete "${item.name}"? It has ${contentsText(item)}.`)) {
      void editor.deleteWorld(item.id).then(onDeleted);
    }
  };
  return (
    <li className="world-row" data-world-row={item.id} data-current={current || undefined}>
      <span className="world-row-name">{item.name}</span>
      <span className="world-row-meta">{current ? "Open now" : contentsText(item)}</span>
      {current ? (
        <span />
      ) : (
        <button
          type="button"
          aria-label={`Open ${item.name}`}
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
      <button
        type="button"
        aria-label={`Delete ${item.name}`}
        disabled={disabled}
        onClick={onDelete}
      >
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
              onDeleted={() => {
                if (document.activeElement === document.body) dialog.current?.focus();
              }}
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

function VersionRow({
  editor,
  version,
  comparing,
  writable,
  onCompare,
}: {
  readonly editor: IEditor;
  readonly version: WorldVersionEntry;
  readonly comparing: boolean;
  readonly writable: boolean;
  readonly onCompare: () => void;
}) {
  const onDelete = (): void => {
    if (window.confirm(`Delete version "${version.name}"?`))
      void editor.removeVersion(version.version);
  };
  return (
    <li className="world-row" data-version={version.version} data-current={comparing || undefined}>
      <span className="world-row-name">{version.name}</span>
      <span className="world-row-meta">{savedAt.format(version.savedAt)}</span>
      <button
        type="button"
        aria-pressed={comparing}
        onClick={() =>
          void editor.compareWithVersion(comparing ? null : version.version).then((done) => {
            if (done && !comparing) onCompare();
          })
        }
      >
        {comparing ? "Stop comparing" : "Compare"}
      </button>
      <button
        type="button"
        disabled={!writable}
        aria-label={`Delete version ${version.name}`}
        onClick={onDelete}
      >
        Delete
      </button>
    </li>
  );
}

function VersionsDialog({
  editor,
  snapshot,
  onClose,
}: {
  readonly editor: IEditor;
  readonly snapshot: ShellSnapshot;
  readonly onClose: () => void;
}) {
  const titleId = useId();
  const dialog = useRef<HTMLElement>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const [name, setName] = useState("");
  useDialogFocus(dialog, nameField);
  const { versions, comparison } = editor;
  const stored =
    snapshot.status === "ready" && snapshot.world !== null && snapshot.storageError === null;
  const writable = stored && !snapshot.readOnly;
  const issue = editor.worldNameIssue(name);
  const full = versions.length >= editor.versionsLimit;
  const onSave = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (issue !== null || full) return;
    void editor.saveVersion(name).then((saved) => {
      if (saved) setName("");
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
        className="worlds-dialog versions-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        <header className="dialog-head">
          <h2 id={titleId}>Versions</h2>
          <button type="button" className="overlay-close" onClick={onClose}>
            Close <kbd>Esc</kbd>
          </button>
        </header>
        <form className="world-new" onSubmit={onSave}>
          <label className="world-new-label" htmlFor={`${titleId}-name`}>
            Save this layout as
          </label>
          <input
            ref={nameField}
            id={`${titleId}-name`}
            type="text"
            value={name}
            maxLength={editor.worldNameMaxLength}
            placeholder={`Version ${versions.length + 1}`}
            aria-invalid={issue !== null}
            disabled={!writable}
            onChange={(event) => setName(event.currentTarget.value)}
          />
          <button
            type="submit"
            className="button-primary"
            disabled={!writable || issue !== null || full}
          >
            Save version
          </button>
          {issue !== null && <p className="world-name-issue">The name {issue}.</p>}
          {full && (
            <p className="world-name-issue">
              This world keeps {editor.versionsLimit} versions. Delete one to save another.
            </p>
          )}
        </form>
        {versions.length === 0 ? (
          <p className="versions-empty">
            Save a version to see later what was added, removed or moved.
          </p>
        ) : (
          <ul className="world-list" aria-label="Saved versions">
            {versions.toReversed().map((version) => (
              <VersionRow
                key={version.version}
                editor={editor}
                version={version}
                comparing={comparison?.version === version.version}
                writable={writable}
                onCompare={onClose}
              />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
