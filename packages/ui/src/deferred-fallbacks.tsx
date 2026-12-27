import type { PlaySnapshot, ShellMode } from "@brr/client";
import { PlayLeaveButton } from "./play-leave-button.tsx";
import type { DeferredPanelsStatus } from "./use-deferred-panels.ts";

const GLANCE: Readonly<Record<DeferredPanelsStatus, string>> = {
  loading: "Loading…",
  failed: "Didn't load",
  reload: "Didn't load",
};

function reloadPage(): void {
  window.location.reload();
}

function DeferredFailure({
  status,
  onRetry,
}: {
  readonly status: Exclude<DeferredPanelsStatus, "loading">;
  readonly onRetry: () => void;
}) {
  return status === "failed" ? (
    <div className="deferred-failure" role="alert">
      <p>This part of the editor didn&apos;t load. Check your connection, then try again.</p>
      <button type="button" data-action="retry-deferred-panels" onClick={onRetry}>
        Try again
      </button>
    </div>
  ) : (
    <div className="deferred-failure" role="alert">
      <p>This part of the editor couldn&apos;t load. Reload the page to load it.</p>
      <button type="button" data-action="reload-page" onClick={reloadPage}>
        Reload the page
      </button>
    </div>
  );
}

export function DeferredPanelsFallback({
  headings,
  status,
  onRetry,
}: {
  readonly headings: ReadonlyArray<string>;
  readonly status: DeferredPanelsStatus;
  readonly onRetry: () => void;
}) {
  return (
    <>
      {headings.map((heading) => (
        <details
          key={heading}
          className="deferred-panel"
          data-deferred={status}
          aria-busy={status === "loading"}
        >
          <summary>
            <h2>{heading}</h2>
            <span className="deferred-glance">{GLANCE[status]}</span>
          </summary>
        </details>
      ))}
      {status !== "loading" && <DeferredFailure status={status} onRetry={onRetry} />}
    </>
  );
}

export function PlayPanelFallback({
  status,
  onRetry,
  play,
  returnTo,
  onLeave,
}: {
  readonly status: DeferredPanelsStatus;
  readonly onRetry: () => void;
  readonly play: PlaySnapshot;
  readonly returnTo: ShellMode;
  readonly onLeave: () => void;
}) {
  return (
    <section
      className="inspector deferred-play"
      data-deferred={status}
      aria-busy={status === "loading"}
    >
      <h2>Play</h2>
      {status === "loading" ? (
        <p className="toolbar-hint">{GLANCE.loading}</p>
      ) : (
        <DeferredFailure status={status} onRetry={onRetry} />
      )}
      <PlayLeaveButton play={play} returnTo={returnTo} onLeave={onLeave} />
    </section>
  );
}
