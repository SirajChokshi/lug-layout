import type { INotices, Notice, NoticeTone } from "@brr/client";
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

function interrupts(tone: NoticeTone): boolean {
  return tone === "warn" || tone === "error";
}

function spokenNotice({ tone, text, action }: Notice): string {
  return tone === "note" && action ? `${text} ${action.label}` : text;
}

function NoticeSpeech({ notice }: { readonly notice: Notice }) {
  const [announced] = useState(spokenNotice(notice));
  return <p>{announced}</p>;
}

function NoticeToast({ notice, notices }: { readonly notice: Notice; readonly notices: INotices }) {
  const { id, text, tone, action } = notice;
  const inProgress = tone === "progress";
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
      role={interrupts(tone) ? "alert" : undefined}
    >
      <p>
        {text}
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
  return (
    <>
      <div className="visually-hidden" role="status" aria-atomic="false">
        {shown
          .filter(({ tone }) => !interrupts(tone))
          .map((notice) => (
            <NoticeSpeech key={notice.id} notice={notice} />
          ))}
      </div>
      {shown.length > 0 && (
        <section className="toasts" aria-label="Notices">
          {shown.map((notice) => (
            <NoticeToast key={notice.id} notice={notice} notices={notices} />
          ))}
        </section>
      )}
    </>
  );
}
