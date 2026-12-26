import type { IStarterWorlds, StarterWorldView, WelcomeView } from "@brr/client";
import { useRef, useState } from "react";
import { AccessibilityControls } from "./accessibility-dialog.tsx";
import { shortcutText } from "./keys.tsx";
import { useDialogFocus } from "./use-dialog-focus.ts";

const PICTURE_WIDTH = 640;
const PICTURE_HEIGHT = 400;

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

function plural(count: number, one: string, many: string): string {
  return `${integer.format(count)} ${count === 1 ? one : many}`;
}

function contentsText(starter: StarterWorldView): string {
  const placements = plural(starter.placements, "placement", "placements");
  return starter.track > 0
    ? `${placements} · ${plural(starter.track, "track piece", "track pieces")}`
    : placements;
}

function StarterButton({
  starters,
  starter,
  view,
}: {
  readonly starters: IStarterWorlds;
  readonly starter: StarterWorldView;
  readonly view: WelcomeView;
}) {
  const opening = view.opening === starter.id;
  return (
    <li>
      <button
        type="button"
        className="starter"
        data-starter={starter.id}
        disabled={view.opening !== null}
        aria-busy={opening}
        onPointerEnter={() => starters.prepare()}
        onFocus={() => starters.prepare()}
        onClick={() => void starters.open(starter.id)}
      >
        {starter.picture !== null && (
          <img
            className="starter-picture"
            src={starter.picture}
            alt=""
            width={PICTURE_WIDTH}
            height={PICTURE_HEIGHT}
            decoding="async"
          />
        )}
        <strong className="starter-name">{starter.name}</strong>
        <span className="starter-summary">{starter.summary}</span>
        <span className="starter-meta">{opening ? "Opening…" : contentsText(starter)}</span>
      </button>
    </li>
  );
}

export function WelcomeCard({
  starters,
  view,
  onImport,
}: {
  readonly starters: IStarterWorlds;
  readonly view: WelcomeView;
  readonly onImport: () => void;
}) {
  const dialog = useRef<HTMLElement>(null);
  const [accessibilityOpen, setAccessibilityOpen] = useState(false);
  useDialogFocus(dialog);
  const reading = view.shelf === "unread" || view.shelf === "reading";
  const blocked = view.blockedByUnsaved;
  const onDiscardAndOpen = (): void => {
    if (blocked === null) return;
    const starter = view.starters.find((s) => s.id === blocked.starter)?.name ?? blocked.starter;
    if (
      window.confirm(
        `Discard the edits made since "${blocked.world}" was last saved, and open "${starter}"?`,
      )
    ) {
      void starters.discardUnsavedAndOpen();
    }
  };
  return (
    <div
      className="overlay"
      onPointerDown={(event) => event.target === event.currentTarget && starters.dismiss()}
    >
      <section
        ref={dialog}
        className="welcome"
        role="dialog"
        aria-modal="true"
        aria-labelledby="welcome-title"
        tabIndex={-1}
        data-shelf={view.shelf}
        data-opening={view.opening ?? ""}
      >
        <h2 id="welcome-title">Start a layout</h2>
        {reading && <p className="welcome-note">Loading…</p>}
        <ul className="starter-list">
          {view.starters.map((starter) => (
            <StarterButton key={starter.id} starters={starters} starter={starter} view={view} />
          ))}
        </ul>
        <p className="welcome-import">
          Built something yourself? Bring in an LDraw (.ldr, .mpd) or Studio (.io) file, or drop it
          on the table.{" "}
          <button
            type="button"
            data-action="import-model"
            disabled={view.opening !== null}
            onClick={() => {
              starters.dismiss();
              onImport();
            }}
          >
            Import a model file… <kbd>{shortcutText("import-model")}</kbd>
          </button>
        </p>
        {view.error !== null && (
          <p className="error" role="alert">
            {view.error}
          </p>
        )}
        {blocked !== null && (
          <button
            type="button"
            className="welcome-discard"
            data-action="discard-unsaved-and-open"
            disabled={view.opening !== null}
            onClick={onDiscardAndOpen}
          >
            Discard unsaved edits and open
          </button>
        )}
        <button
          type="button"
          className="overlay-close welcome-empty"
          data-action="start-empty"
          onClick={() => starters.dismiss()}
        >
          Start with an empty table <kbd>{shortcutText("select-tool")}</kbd>
        </button>
        <details
          className="welcome-accessibility"
          onToggle={(event) => setAccessibilityOpen(event.currentTarget.open)}
        >
          <summary data-action="welcome-accessibility">Accessibility</summary>
          {accessibilityOpen && <AccessibilityControls />}
        </details>
      </section>
    </div>
  );
}
