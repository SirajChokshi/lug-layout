import type {
  IInputController,
  IShowcase,
  PictureScale,
  PictureStatus,
  ShowcaseSnapshot,
} from "@brr/client";
import { useEffect, useState, useSyncExternalStore } from "react";
import { downloadBlob } from "./download.ts";
import { Icon } from "./icons/icon.tsx";
import { FirstChord } from "./keys.tsx";

const PICTURE_SAVED_SHOWN_MS = 8000;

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

export function useShownPictureStatus(picture: PictureStatus): string | null {
  const [expired, setExpired] = useState<PictureStatus | null>(null);
  useEffect(() => {
    if (picture.kind !== "saved") return undefined;
    const timer = window.setTimeout(() => setExpired(picture), PICTURE_SAVED_SHOWN_MS);
    return () => window.clearTimeout(timer);
  }, [picture]);
  return picture === expired ? null : pictureStatusText(picture);
}

function pictureStatusText(status: PictureStatus): string | null {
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

export function ShowcaseBar({
  showcase,
  input,
}: {
  readonly showcase: IShowcase;
  readonly input: IInputController;
}) {
  const { on, picture } = useShowcaseSnapshot(showcase);
  const status = useShownPictureStatus(picture);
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
          onClick={(event) => input.run("save-picture", event.timeStamp)}
        >
          <Icon name="camera" />
          Save picture
        </button>
        <button
          type="button"
          data-action="leave-showcase"
          title="Back to the editor"
          onClick={(event) => input.run("leave-showcase", event.timeStamp)}
        >
          Leave
          <FirstChord id="leave-showcase" />
        </button>
      </div>
    </section>
  );
}
