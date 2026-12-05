import type {
  IShowcase,
  PictureScale,
  PictureStatus,
  ShowcaseCommandId,
  ShowcaseSnapshot,
} from "@brr/client";
import { useSyncExternalStore } from "react";
import { downloadBlob } from "./download.ts";
import { Icon } from "./icons/icon.tsx";
import { FirstChord } from "./keys.tsx";

export function useShowcaseSnapshot(showcase: IShowcase): ShowcaseSnapshot {
  return useSyncExternalStore(
    (listener) => showcase.subscribe(listener),
    () => showcase.snapshot(),
  );
}

export function savePictureFile(showcase: IShowcase, scale: PictureScale): void {
  void showcase.savePicture(scale).then((saved) => {
    if (saved) downloadBlob(saved.fileName, saved.blob);
  });
}

export function runShowcaseCommand(showcase: IShowcase, id: ShowcaseCommandId): void {
  switch (id) {
    case "toggle-showcase":
      showcase.setOn(!showcase.snapshot().on);
      return;
    case "leave-showcase":
      showcase.setOn(false);
      return;
    case "save-picture":
      savePictureFile(showcase, 1);
      return;
    case "save-picture-2x":
      savePictureFile(showcase, 2);
      return;
    default: {
      const unhandled: never = id;
      throw new Error(`unhandled showcase command ${String(unhandled)}`);
    }
  }
}

export function pictureStatusText(status: PictureStatus): string | null {
  switch (status.kind) {
    case "idle":
      return null;
    case "saving":
      return "Saving picture…";
    case "saved":
      return `Saved ${status.fileName} · ${status.widthPx} × ${status.heightPx} px`;
    case "failed":
      return `Couldn't save the picture: ${status.reason}`;
    default: {
      const unhandled: never = status;
      throw new Error(`unhandled picture status ${String(unhandled)}`);
    }
  }
}

export function ShowcaseBar({ showcase }: { readonly showcase: IShowcase }) {
  const { on, picture } = useShowcaseSnapshot(showcase);
  const status = pictureStatusText(picture);
  return (
    <section aria-label="Showcase" hidden={!on}>
      <div className="showcase-bar" role="toolbar" aria-label="Showcase view">
        {status !== null && (
          <p className="showcase-status" role="status" data-picture={picture.kind}>
            {status}
          </p>
        )}
        <button
          type="button"
          data-action="save-picture"
          disabled={picture.kind === "saving"}
          title="Save this view as a PNG picture"
          onClick={() => runShowcaseCommand(showcase, "save-picture")}
        >
          <Icon name="camera" />
          Save picture
        </button>
        <button
          type="button"
          data-action="leave-showcase"
          title="Back to the editor"
          onClick={() => runShowcaseCommand(showcase, "leave-showcase")}
        >
          Leave
          <FirstChord id="leave-showcase" />
        </button>
      </div>
    </section>
  );
}
