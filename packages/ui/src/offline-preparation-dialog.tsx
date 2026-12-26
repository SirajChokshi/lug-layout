import type { IEditor, IOfflinePreparation } from "@brr/client";
import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
} from "react";
import { useDialogFocus } from "./use-dialog-focus.ts";

const integer = new Intl.NumberFormat("en-US");
const SHOWN_MISSING = 50;

export function OfflinePreparationDialog({
  editor,
  preparation,
  onClose,
}: {
  readonly editor: IEditor;
  readonly preparation: IOfflinePreparation;
  readonly onClose: () => void;
}) {
  const titleId = useId();
  const dialog = useRef<HTMLElement>(null);
  useDialogFocus(dialog);
  const view = useSyncExternalStore(
    (listener) => preparation.subscribe(listener),
    () => preparation.view(),
  );
  const editorState = useSyncExternalStore(
    (listener) => editor.subscribe(listener),
    () => editor.snapshot(),
  );
  const [online, setOnline] = useState(() => navigator.onLine);
  const [attempted, setAttempted] = useState(false);
  const worldId = editorState.world?.id ?? null;

  useEffect(() => {
    let active = true;
    const refresh = async (): Promise<void> => {
      await preparation.check();
      if (active && preparation.view().report?.worldId !== worldId) await preparation.check();
    };
    void refresh();
    return () => {
      active = false;
    };
  }, [preparation, worldId]);

  useEffect(() => {
    const changed = (): void => setOnline(navigator.onLine);
    window.addEventListener("online", changed);
    window.addEventListener("offline", changed);
    return () => {
      window.removeEventListener("online", changed);
      window.removeEventListener("offline", changed);
    };
  }, []);

  const busy = view.phase !== "idle";
  const report = view.report?.worldId === worldId ? view.report : null;
  const changed =
    report !== null && (editorState.unsavedEdits || editorState.world?.save === "failed");
  const ready = report?.ready === true && !changed && !busy;
  const name = editorState.world?.name ?? "";

  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    onClose();
  };

  let status: string;
  if (view.cancelling === true) status = "Cancelling download…";
  else if (view.phase === "checking") status = "Checking what's saved on this device…";
  else if (view.phase === "downloading")
    status = `Downloading… ${integer.format(view.downloaded)} files downloaded, ${integer.format(view.checked)} checked.`;
  else if (view.error !== null) status = "Couldn't check this world.";
  else if (report?.cancelled === true)
    status = "Download cancelled. Files already downloaded are still saved on this device.";
  else if (changed)
    status = `${name} has unsaved changes. Download again to save them for offline use.`;
  else if (ready) status = `${name} is ready for offline use.`;
  else if (report !== null)
    status = `${name} isn't ready for offline use: ${integer.format(report.missing.length)} ${report.missing.length === 1 ? "item is" : "items are"} missing.`;
  else status = "Checking what's saved on this device…";

  return (
    <div
      className="overlay"
      onPointerDown={(event) => event.target === event.currentTarget && onClose()}
    >
      <section
        ref={dialog}
        className="worlds-dialog offline-preparation"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        data-offline-ready={ready ? "true" : "false"}
      >
        <header className="dialog-head">
          <h2 id={titleId}>Prepare for offline use</h2>
          <button type="button" className="overlay-close" onClick={onClose}>
            Close <kbd>Esc</kbd>
          </button>
        </header>
        <div className="offline-preparation-body">
          <p>
            Download this world and its library to this device before you go to the show. You can
            then open and edit the world without an internet connection.
          </p>
          <p className="offline-preparation-status" role="status">
            {status}
          </p>
          {view.phase === "downloading" && (
            <p className="world-list-note">
              You can close this dialog and the download will continue.
            </p>
          )}
          {view.error !== null && <p className="offline-preparation-error">{view.error}</p>}
          {report !== null && (
            <ul className="offline-preparation-groups" aria-label="Offline contents">
              {report.groups.map((group) => (
                <li key={group.id} data-group={group.id}>
                  <span>{group.title}</span>
                  <span>
                    {integer.format(group.kept)} of {integer.format(group.total)} saved
                  </span>
                </li>
              ))}
            </ul>
          )}
          {!busy && report !== null && report.missing.length > 0 && (
            <div>
              <h3>Missing</h3>
              <ul className="offline-preparation-missing" aria-label="Missing items">
                {report.missing.slice(0, SHOWN_MISSING).map((item) => (
                  <li key={item.id}>
                    <strong>{item.name}</strong>
                    <span>{item.reason}</span>
                  </li>
                ))}
              </ul>
              {report.missing.length > SHOWN_MISSING && (
                <p className="world-list-note">
                  And {integer.format(report.missing.length - SHOWN_MISSING)} more.
                </p>
              )}
            </div>
          )}
          {!online && (
            <p className="world-list-note">
              You're offline. Connect to the internet to download anything that's missing.
            </p>
          )}
          {ready && report !== null && !report.persistent && (
            <p className="world-list-note">
              This browser may clear saved data if the device runs low on space. Export a .brr.zip
              copy to keep a backup.
            </p>
          )}
          <p className="world-list-note">
            The download includes the built-in library, this world's imported models and your club
            library's models. Other individual parts and sets under More sets still need an internet
            connection.
          </p>
        </div>
        <div className="offline-preparation-actions">
          {view.phase === "downloading" && (
            <button
              type="button"
              data-action="cancel-offline"
              disabled={view.cancelling === true}
              onClick={() => preparation.cancel()}
            >
              Cancel download
            </button>
          )}
          <button
            type="button"
            data-action="check-offline"
            disabled={busy}
            onClick={() => void preparation.check()}
          >
            Check again
          </button>
          {!ready && (
            <button
              type="button"
              className="button-primary"
              data-action="download-offline"
              disabled={busy || !online}
              onClick={() => {
                setAttempted(true);
                void preparation.download();
              }}
            >
              {attempted || report?.missing.some((item) => item.reason !== "Not downloaded yet.")
                ? "Retry download"
                : "Download for offline use"}
            </button>
          )}
        </div>
      </section>
    </div>
  );
}
