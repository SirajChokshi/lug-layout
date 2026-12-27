import type { INotices, Notice } from "@brr/client";
import { useEffect, useState, useSyncExternalStore } from "react";
import { keepFocusNear } from "./use-editor-input.ts";

const NOTE_SHOWN_MS = 8000;
const ELAPSED_SHOWN_AFTER_S = 3;
const SECOND_MS = 1000;

function useElapsedSeconds(counting: boolean): number {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!counting) return undefined;
    const started = performance.now();
    const timer = window.setInterval(
      () => setSeconds(Math.floor((performance.now() - started) / SECOND_MS)),
      SECOND_MS,
    );
    return () => window.clearInterval(timer);
  }, [counting]);
  return seconds;
}

function NoticeToast({ notice, notices }: { readonly notice: Notice; readonly notices: INotices }) {
  const { id, text, tone, action } = notice;
  const inProgress = tone === "progress";
  const [announced] = useState(text);
  const elapsed = useElapsedSeconds(inProgress);
  const offered = action !== undefined;
  const [pointed, setPointed] = useState(false);
  const [focused, setFocused] = useState(false);
  const attended = pointed || focused;
  useEffect(() => {
    if (tone !== "note" || offered || attended) return undefined;
    const timer = window.setTimeout(() => notices.dismiss(id), NOTE_SHOWN_MS);
    return () => window.clearTimeout(timer);
  }, [notices, id, tone, offered, attended]);
  return (
    <div
      onPointerEnter={() => setPointed(true)}
      onPointerLeave={() => setPointed(false)}
      onFocus={() => setFocused(true)}
      onBlur={({ currentTarget, relatedTarget }) =>
        setFocused(relatedTarget instanceof Node && currentTarget.contains(relatedTarget))
      }
      className="toast"
      data-tone={tone}
      role={inProgress ? undefined : tone === "warn" || tone === "error" ? "alert" : "status"}
    >
      <p>
        {inProgress && (
          <span role="status" className={text === announced ? undefined : "visually-hidden"}>
            {announced}
          </span>
        )}
        {(!inProgress || text !== announced) && text}
        {elapsed >= ELAPSED_SHOWN_AFTER_S && <span className="toast-elapsed"> {elapsed} s</span>}
      </p>
      {action && (
        <button
          type="button"
          className="toast-action"
          data-action={action.name}
          onClick={(event) => action.run(event.timeStamp)}
        >
          {action.label}
        </button>
      )}
      <button
        type="button"
        className="toast-dismiss"
        aria-label="Dismiss"
        title="Dismiss"
        onClick={(event) => {
          keepFocusNear(event.currentTarget, ".toasts");
          notices.dismiss(id);
        }}
      >
        ×
      </button>
    </div>
  );
}

export function Toasts({ notices }: { readonly notices: INotices }) {
  const shown = useSyncExternalStore(
    (listener) => notices.subscribe(listener),
    () => notices.notices(),
  );
  if (shown.length === 0) return null;
  return (
    <section className="toasts" aria-label="Notices">
      {shown.map((notice) => (
        <NoticeToast key={notice.id} notice={notice} notices={notices} />
      ))}
    </section>
  );
}
