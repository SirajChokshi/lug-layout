import {
  newWorldName,
  unusedVersionName,
  type FileCommandId,
  type IConfirmations,
  type IEditor,
  type IOfflinePreparation,
  type IStarterWorlds,
  type MemberReview,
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
import { useConfirmations } from "./confirm-dialog.tsx";
import { downloadBlob } from "./download.ts";
import { MemberPreviewDialog } from "./member-preview-dialog.tsx";
import type { ModelFilePicker } from "./model-file-picker.tsx";
import {
  BLUEBRICK_FILE_ACCEPT,
  blueBrickFile,
  openBlueBrickFile,
  openChosenFile,
} from "./model-files.ts";
import { OfflinePreparationDialog } from "./offline-preparation-dialog.tsx";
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

function deliverExport(exported: ReportedWorldExport): void {
  try {
    const bytes = exported.bytes;
    const buffer = bytes.buffer;
    const data =
      buffer instanceof ArrayBuffer
        ? new Uint8Array(buffer, bytes.byteOffset, bytes.byteLength)
        : bytes.slice();
    downloadBlob(exported.fileName, new Blob([data], { type: "application/zip" }));
  } catch (error) {
    exported.undelivered(error);
    return;
  }
  exported.delivered();
}

export function replacingUnsavedWorld(
  editor: Pick<IEditor, "snapshot">,
  confirmations: IConfirmations,
  replacement: string,
  replace: () => unknown,
  cancel: () => void = () => undefined,
): void {
  const { storageError, unsavedEdits, world } = editor.snapshot();
  if (storageError === null || !unsavedEdits) {
    replace();
    return;
  }
  void confirmations
    .ask({
      title: `Replace unsaved "${world?.name ?? ""}"?`,
      detail: `Its unsaved edits will be lost when ${replacement} opens.`,
      action: "Replace",
    })
    .then((confirmed) => {
      if (confirmed) return replace();
      cancel();
      return undefined;
    });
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
      void editor.saveAgainIfFailed();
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
  offlinePreparation?: IOfflinePreparation,
): FileCommands {
  const confirmations = useConfirmations();
  const worldInput = useRef<HTMLInputElement>(null);
  const addInput = useRef<HTMLInputElement>(null);
  const planInput = useRef<HTMLInputElement>(null);
  const [worlds, setWorlds] = useState<WorldsFocus | null>(null);
  const [versions, setVersions] = useState(false);
  const [memberReview, setMemberReview] = useState<{
    readonly review: MemberReview;
    readonly close: () => void;
  } | null>(null);
  const [offline, setOffline] = useState(false);
  useUnloadGuard(snapshot.unsavedEdits);
  useStoredWorldCheck(editor);
  const closeDialog = useCallback(() => {
    setWorlds(null);
    setVersions(false);
    setOffline(false);
    memberReview?.close();
  }, [memberReview]);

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
        case "prepare-offline":
          setOffline(true);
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
        case "open-club-folder":
          picker.pickClubFolder();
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
        case "open-plan":
          planInput.current?.click();
          return;
        case "save-plan": {
          const { activePlan } = editor.snapshot();
          if (activePlan === null) return;
          void editor.exportPlan(activePlan).then((file) => {
            if (file) {
              downloadBlob(
                file.fileName,
                new Blob([file.bytes.slice()], { type: "application/zip" }),
              );
            }
          });
          return;
        }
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
    void openChosenFile(editor, file, (added) =>
      editor.reviewMemberWorld(
        added,
        (review) =>
          new Promise<void>((resolve) => {
            setMemberReview({
              review,
              close: () => {
                setMemberReview(null);
                resolve();
              },
            });
          }),
      ),
    ).finally(() => {
      input.value = "";
    });
  };

  const onOpenPlan = (event: ChangeEvent<HTMLInputElement>): void => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    void openChosenFile(editor, file, (chosen) => editor.openPlan(chosen)).finally(() => {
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
    replacingUnsavedWorld(
      editor,
      confirmations,
      file.name,
      () =>
        openChosenFile(editor, file, ({ name, bytes }) => editor.importWorld(bytes, name)).finally(
          () => {
            input.value = "";
          },
        ),
      () => {
        input.value = "";
      },
    );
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
      <input
        ref={planInput}
        className="world-import"
        type="file"
        accept=".zip,application/zip"
        aria-label="Open a .brrplan.zip plan file"
        onChange={onOpenPlan}
      />
      {worlds !== null && (
        <WorldsDialog editor={editor} snapshot={snapshot} focus={worlds} onClose={closeDialog} />
      )}
      {versions && <VersionsDialog editor={editor} snapshot={snapshot} onClose={closeDialog} />}
      {memberReview !== null && (
        <MemberPreviewDialog review={memberReview.review} onClose={memberReview.close} />
      )}
      {offline && offlinePreparation !== undefined && (
        <OfflinePreparationDialog
          editor={editor}
          preparation={offlinePreparation}
          onClose={closeDialog}
        />
      )}
    </>
  );

  return {
    run,
    dialogOpen: worlds !== null || versions || offline || memberReview !== null,
    closeDialog,
    elements,
  };
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const relativeTime = new Intl.RelativeTimeFormat("en-US", { numeric: "auto" });
const savedDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function savedText(savedMs: number, now: number): string {
  const ago = Math.max(0, now - savedMs);
  if (ago < MINUTE_MS) return "Saved just now";
  if (ago < HOUR_MS) return `Saved ${relativeTime.format(-Math.floor(ago / MINUTE_MS), "minute")}`;
  if (ago < DAY_MS) return `Saved ${relativeTime.format(-Math.floor(ago / HOUR_MS), "hour")}`;
  if (ago < 7 * DAY_MS) return `Saved ${relativeTime.format(-Math.floor(ago / DAY_MS), "day")}`;
  return `Saved ${savedDate.format(savedMs)}`;
}

export function contentsText(item: Pick<WorldIndexEntry, "placements" | "track">): string {
  if (item.placements === 0 && item.track === 0) return "Empty";
  const parts = [plural(item.placements, "piece", "pieces")];
  if (item.track > 0) parts.push(plural(item.track, "track piece", "track pieces"));
  return parts.join(" · ");
}

type PictureState =
  | { readonly kind: "drawing" }
  | { readonly kind: "drawn"; readonly url: string }
  | { readonly kind: "none" };

function WorldPicture({
  editor,
  item,
}: {
  readonly editor: IEditor;
  readonly item: WorldIndexEntry;
}) {
  const [picture, setPicture] = useState<PictureState>({ kind: "drawing" });
  const empty = item.placements === 0 && item.track === 0;
  useEffect(() => {
    if (item.placements === 0 && item.track === 0) return;
    let live = true;
    let asked = 0;
    const ask = (): void => {
      const asking = ++asked;
      void editor.worldPicture(item.id).then((url) => {
        if (live && asking === asked) {
          setPicture(url === null ? { kind: "none" } : { kind: "drawn", url });
        }
      });
    };
    const unwatch = editor.watchWorldPictures((id) => {
      if (id === item.id) ask();
    });
    ask();
    return () => {
      live = false;
      unwatch();
    };
  }, [editor, item]);
  if (empty || picture.kind === "none") {
    return (
      <span className="world-row-picture world-row-picture-none" data-world-picture="none">
        {empty ? "Empty" : "No picture"}
      </span>
    );
  }
  if (picture.kind === "drawing") {
    return (
      <span className="world-row-picture world-row-picture-none" data-world-picture="drawing" />
    );
  }
  return (
    <img
      className="world-row-picture"
      src={picture.url}
      alt={`Picture of ${item.name}`}
      data-world-picture="drawn"
    />
  );
}

function WorldRename({
  editor,
  item,
  onDone,
}: {
  readonly editor: IEditor;
  readonly item: WorldIndexEntry;
  readonly onDone: () => void;
}) {
  const [draft, setDraft] = useState(item.name);
  const field = useRef<HTMLInputElement>(null);
  const settled = useRef(false);
  useEffect(() => field.current?.select(), []);
  const issue = editor.worldRenameIssue(item.id, draft);
  const finish = (): void => {
    settled.current = true;
    onDone();
  };
  const commit = (): void => {
    if (settled.current || issue !== null) return;
    finish();
    if (draft.trim() !== item.name) void editor.renameWorld(item.id, draft);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      finish();
    } else if (event.key === "Enter") {
      event.preventDefault();
      commit();
    }
  };
  return (
    <span className="world-row-rename">
      <input
        ref={field}
        type="text"
        value={draft}
        maxLength={editor.worldNameMaxLength}
        aria-label={`New name for ${item.name}`}
        aria-invalid={issue !== null}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onKeyDown={onKeyDown}
        onBlur={() => {
          if (settled.current) return;
          if (issue === null) commit();
          else finish();
        }}
      />
      {issue !== null && <span className="world-name-issue">The name {issue}.</span>}
    </span>
  );
}

function deletePrompt(name: string, versions: number | null): string {
  if (versions === 0) return `Delete "${name}"?`;
  if (versions === null) return `Delete "${name}" and any named versions it has?`;
  const going = versions === 1 ? "named version" : `${versions} named versions`;
  return `Delete "${name}" and its ${going}?`;
}

function WorldRow({
  editor,
  item,
  current,
  disabled,
  now,
  onOpened,
  onDeleted,
}: {
  readonly editor: IEditor;
  readonly item: WorldIndexEntry;
  readonly current: boolean;
  readonly disabled: boolean;
  readonly now: number;
  readonly onOpened: () => void;
  readonly onDeleted: () => void;
}) {
  const [renaming, setRenaming] = useState(false);
  const confirmations = useConfirmations();
  const deleting = useRef(false);
  const onDelete = async (): Promise<void> => {
    if (deleting.current) return;
    deleting.current = true;
    try {
      const versions = await editor.versionCount(item.id);
      const contents =
        item.placements === 0 && item.track === 0 ? "It is empty" : `It has ${contentsText(item)}`;
      const confirmed = await confirmations.ask({
        title: deletePrompt(item.name, versions),
        detail: `${contents}. This can't be undone.`,
        action: "Delete",
      });
      if (confirmed) await editor.deleteWorld(item.id).then(onDeleted);
    } finally {
      deleting.current = false;
    }
  };
  return (
    <li className="world-row" data-world-row={item.id} data-current={current || undefined}>
      <WorldPicture editor={editor} item={item} />
      <span className="world-row-text">
        {renaming ? (
          <WorldRename editor={editor} item={item} onDone={() => setRenaming(false)} />
        ) : (
          <span className="world-row-name">
            {item.name}
            {current && <span className="world-row-open-now">Open now</span>}
          </span>
        )}
        <span className="world-row-meta" data-world-contents="">
          {contentsText(item)}
        </span>
        <time className="world-row-meta" dateTime={new Date(item.savedAt).toISOString()}>
          {savedText(item.savedAt, now)}
        </time>
      </span>
      <span className="world-row-actions">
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
          data-action="rename-world"
          disabled={disabled || renaming}
          onClick={() => setRenaming(true)}
        >
          Rename
        </button>
        <button
          type="button"
          aria-label={`Delete ${item.name}`}
          disabled={disabled}
          onClick={() => void onDelete()}
        >
          Delete
        </button>
      </span>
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
  const [openedAt] = useState(() => Date.now());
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
              now={openedAt}
              onOpened={onClose}
              onDeleted={() => {
                if (document.activeElement === document.body) dialog.current?.focus();
              }}
            />
          ))}
        </ul>
        <p className="world-list-note">
          Undo history stays behind when you open another world. Everything you built is saved.
        </p>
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
  world,
  version,
  comparing,
  writable,
  onCompare,
  onOpened,
}: {
  readonly editor: IEditor;
  readonly world: string;
  readonly version: WorldVersionEntry;
  readonly comparing: boolean;
  readonly writable: boolean;
  readonly onCompare: () => void;
  readonly onOpened: () => void;
}) {
  const confirmations = useConfirmations();
  const onDelete = (): void => {
    void confirmations
      .ask({
        title: `Delete version "${version.name}"?`,
        detail: "This can't be undone.",
        action: "Delete",
      })
      .then((confirmed) => {
        if (confirmed) void editor.removeVersion(world, version.version);
      });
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
        aria-label={`Open version ${version.name} as a new world`}
        onClick={() =>
          void editor.openVersion(version.version).then((opened) => {
            if (opened) onOpened();
          })
        }
      >
        Open as new world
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
            placeholder={unusedVersionName(versions)}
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
                world={snapshot.world?.id ?? ""}
                version={version}
                comparing={comparison?.version === version.version}
                writable={writable}
                onCompare={onClose}
                onOpened={onClose}
              />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
