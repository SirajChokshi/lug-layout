import { assetCacheWrites, type IEditor, type IShowcase, type WorldFileView } from "@brr/client";
import { useId, useRef, useSyncExternalStore } from "react";
import { useConfirmations } from "./confirm-dialog.tsx";
import { contentsText, exportWorldFile } from "./file-menu.tsx";
import { Icon } from "./icons/icon.tsx";
import { useShowcaseSnapshot, useShownPictureStatus } from "./showcase-bar.tsx";
import type { ShellSnapshot } from "./use-editor.ts";

function mayBeCleared(snapshot: ShellSnapshot): boolean {
  return (
    snapshot.status === "ready" &&
    snapshot.storageError === null &&
    snapshot.storageKept === "best-effort" &&
    (snapshot.placements > 0 || (snapshot.world?.track ?? 0) > 0)
  );
}

function saveGlance(save: Exclude<WorldFileView["save"], "deleted">): string {
  switch (save) {
    case "saving":
      return "Saving…";
    case "saved":
      return "Saved";
    case "failed":
    case "off":
      return "Not saved";
    default: {
      const unhandled: never = save;
      throw new Error(`unhandled ${String(unhandled)}`);
    }
  }
}

interface ReadOnlyFlag {
  readonly text: string;
  readonly title?: string;
}

function readOnlyFlagOf(
  { newerStations, partUnread }: WorldFileView,
  savedElsewhere: boolean,
): ReadOnlyFlag {
  if (partUnread) return { text: "Read-only: part of it can't be read" };
  if (newerStations) return { text: "Read-only: newer stations.json" };
  if (savedElsewhere) return { text: "Not saved: another tab saved newer work" };
  return {
    text: "Following another tab",
    title: "Pick something to place or change something here to edit in this tab",
  };
}

function BackupFlag({ editor, narrow }: { readonly editor: IEditor; readonly narrow: boolean }) {
  const note = useRef<HTMLDivElement>(null);
  const noteId = useId();
  return (
    <>
      <button
        type="button"
        className="world-flag world-not-kept"
        data-storage="best-effort"
        aria-label="Browser may clear it, download a copy"
        popoverTarget={noteId}
      >
        <Icon name="alert" />
        <span className={narrow ? "visually-hidden" : undefined}>Browser may clear it</span>
      </button>
      <div
        ref={note}
        id={noteId}
        className="world-backup-note"
        popover="auto"
        role="dialog"
        aria-label="Browser may clear it"
      >
        <p>
          This browser can clear saved worlds when it runs low on space. Download a .brr.zip copy to
          keep this one.
        </p>
        <button
          type="button"
          className="button-primary"
          data-action="download-backup"
          onClick={() => {
            exportWorldFile(editor);
            note.current?.hidePopover();
          }}
        >
          Download a copy
        </button>
      </div>
    </>
  );
}

export function WorldTitle({
  editor,
  snapshot,
  showcase,
  narrow,
}: {
  readonly editor: IEditor;
  readonly snapshot: ShellSnapshot;
  readonly showcase: IShowcase;
  readonly narrow: boolean;
}) {
  const confirmations = useConfirmations();
  const { picture } = useShowcaseSnapshot(showcase);
  const pictureStatus = useShownPictureStatus(picture);
  const savingParts = useSyncExternalStore(
    assetCacheWrites.subscribe,
    assetCacheWrites.pending,
    assetCacheWrites.pending,
  );
  const { world, storageError, readOnly, opening, savedElsewhere, status } = snapshot;
  if (world === null) return null;
  const readOnlyFlag = readOnlyFlagOf(world, savedElsewhere);
  const flagged = mayBeCleared(snapshot);
  const quiet =
    narrow &&
    (world.save === "saved" || (world.save === "saving" && flagged) || storageError !== null);
  return (
    <div className="world-title" data-world-id={world.id ?? ""} data-save={world.save}>
      <span className="world-title-name">{world.name}</span>
      {opening !== null ? (
        <span className="world-save" data-opening="1">
          {opening.models === 0
            ? "Opening"
            : `Opening, ${opening.imported} of ${opening.models} models`}
        </span>
      ) : world.save === "deleted" ? null : (
        <span
          className={quiet ? "world-save visually-hidden" : "world-save"}
          data-save={world.save}
          title={contentsText(world)}
        >
          {saveGlance(world.save)}
        </span>
      )}
      {savingParts && opening === null && world.save !== "deleted" && (
        <span
          className="world-offline-pending"
          role="status"
          data-offline-pending="1"
          title="Downloaded parts are still being saved to this device. Stay online until this finishes to reopen all parts offline."
        >
          {narrow ? "Saving for offline…" : "Saving parts for offline use…"}
        </span>
      )}
      {world.save === "failed" && !savedElsewhere && (
        <button type="button" className="world-retry" onClick={() => void editor.retrySave()}>
          Retry
        </button>
      )}
      {flagged && <BackupFlag editor={editor} narrow={narrow} />}
      {savedElsewhere && (
        <button
          type="button"
          className="world-retry"
          data-action="open-newer-save"
          title="Another tab saved a newer copy of this world"
          onClick={() => {
            if (!snapshot.unsavedEdits) {
              void editor.discardUnsavedEdits();
              return;
            }
            void confirmations
              .ask({
                title: `Open the newer copy of "${world.name}"?`,
                detail: "The edits this tab couldn't save will be dropped.",
                action: "Open newer copy",
              })
              .then((confirmed) => {
                if (confirmed) void editor.discardUnsavedEdits();
              });
          }}
        >
          Open newer save
        </button>
      )}
      {readOnly && opening === null && (status !== "stopped" || savedElsewhere) && (
        <span className="world-flag" data-read-only="1" title={readOnlyFlag.title}>
          {readOnlyFlag.text}
        </span>
      )}
      {storageError !== null && (
        <span className="world-flag" role="alert" data-storage="unavailable" title={storageError}>
          {narrow ? "Can't save: export" : "This browser can't save: export to keep it"}
        </span>
      )}
      {pictureStatus !== null && (
        <span
          className="world-picture"
          role="status"
          data-picture={picture.kind}
          data-tone={picture.kind === "failed" ? "danger" : undefined}
        >
          {pictureStatus}
        </span>
      )}
    </div>
  );
}
