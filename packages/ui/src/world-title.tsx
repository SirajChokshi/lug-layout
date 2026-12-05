import type { EditorSnapshot, IEditor, IShowcase, WorldFileView } from "@brr/client";
import { exportWorldFile } from "./file-menu.tsx";
import { pictureStatusText, useShowcaseSnapshot } from "./showcase-bar.tsx";

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

function plural(count: number, one: string, many: string): string {
  return `${integer.format(count)} ${count === 1 ? one : many}`;
}

function contentsText(world: WorldFileView): string {
  const placements = plural(world.placements, "placement", "placements");
  return world.track > 0
    ? `${placements} · ${plural(world.track, "track piece", "track pieces")}`
    : placements;
}

function mayBeCleared(snapshot: EditorSnapshot): boolean {
  return (
    snapshot.status === "ready" &&
    snapshot.storageError === null &&
    snapshot.storageKept === "best-effort" &&
    snapshot.placements > 0
  );
}

function saveGlance(save: WorldFileView["save"]): string {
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

export function WorldTitle({
  editor,
  snapshot,
  showcase,
}: {
  readonly editor: IEditor;
  readonly snapshot: EditorSnapshot;
  readonly showcase: IShowcase;
}) {
  const { picture } = useShowcaseSnapshot(showcase);
  const pictureStatus = pictureStatusText(picture);
  const { world, storageError, readOnly } = snapshot;
  if (world === null) return null;
  return (
    <div className="world-title" data-world-id={world.id ?? ""} data-save={world.save}>
      <span className="world-title-name">{world.name}</span>
      <span className="world-save" data-save={world.save} title={contentsText(world)}>
        {saveGlance(world.save)}
      </span>
      {world.save === "failed" && (
        <button type="button" className="world-retry" onClick={() => void editor.retrySave()}>
          Retry
        </button>
      )}
      {mayBeCleared(snapshot) && (
        <button
          type="button"
          className="world-flag world-not-kept"
          data-storage="best-effort"
          title="This browser can clear saved worlds when it runs low on space. Export a .brr.zip to keep a copy."
          onClick={() => exportWorldFile(editor)}
        >
          Not backed up
        </button>
      )}
      {readOnly && (
        <span className="world-flag" data-read-only="1">
          Read-only: open in another tab
        </span>
      )}
      {storageError !== null && (
        <span className="world-flag" data-storage="unavailable" title={storageError}>
          Storage unavailable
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
