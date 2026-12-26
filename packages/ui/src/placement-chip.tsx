import {
  badgeText,
  heldModelJoin,
  placementFeedback,
  placementVerdict,
  showsLate,
  type CanvasKeyEntry,
  type EditorSnapshot,
  type PlacementLine,
  type PlacementVerdict,
} from "@brr/client";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { CueGlyph } from "./canvas-key.tsx";
import { pendingSearch, useLateCue } from "./late-cue.ts";
import { LAYOUT_ID } from "./skip-links.tsx";

const CURSOR_OFFSET_PX = 18;
const EDGE_MARGIN_PX = 8;

interface PointerAt {
  x: number;
  y: number;
}

function clamp(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(value, high));
}

function placeBeside(chip: HTMLElement, pointer: PointerAt): void {
  if (chip.hidden) return;
  const width = chip.offsetWidth;
  const height = chip.offsetHeight;
  const flipX = pointer.x + CURSOR_OFFSET_PX + width + EDGE_MARGIN_PX > window.innerWidth;
  const flipY = pointer.y + CURSOR_OFFSET_PX + height + EDGE_MARGIN_PX > window.innerHeight;
  const x = flipX ? pointer.x - CURSOR_OFFSET_PX - width : pointer.x + CURSOR_OFFSET_PX;
  const y = flipY ? pointer.y - CURSOR_OFFSET_PX - height : pointer.y + CURSOR_OFFSET_PX;
  const left = clamp(x, EDGE_MARGIN_PX, window.innerWidth - width - EDGE_MARGIN_PX);
  const top = clamp(y, EDGE_MARGIN_PX, window.innerHeight - height - EDGE_MARGIN_PX);
  chip.style.transform = `translate(${left}px, ${top}px)`;
}

function byTouch(event: Event): boolean {
  return "pointerType" in event && event.pointerType === "touch";
}

function overLayout(target: EventTarget | null): boolean {
  return target instanceof Element && target.id === LAYOUT_ID;
}

interface PointerSeen {
  readonly at: RefObject<PointerAt>;
  readonly away: boolean;
}

function usePointer(chip: RefObject<HTMLDivElement | null>): PointerSeen {
  const at = useRef<PointerAt>({ x: 0, y: 0 });
  const [away, setAway] = useState(false);
  const seenAway = useRef(false);
  useEffect(() => {
    const see = (next: boolean): void => {
      if (seenAway.current === next) return;
      seenAway.current = next;
      setAway(next);
    };
    const follow = (event: MouseEvent): void => {
      at.current.x = event.clientX;
      at.current.y = event.clientY;
      if (!byTouch(event)) see(!overLayout(event.target));
      if (chip.current) placeBeside(chip.current, at.current);
    };
    const leave = (event: Event): void => {
      if (!byTouch(event)) see(true);
    };
    const page = document.documentElement;
    window.addEventListener("pointermove", follow, { passive: true });
    window.addEventListener("dragover", follow, { passive: true });
    page.addEventListener("pointerleave", leave, { passive: true });
    return () => {
      window.removeEventListener("pointermove", follow);
      window.removeEventListener("dragover", follow);
      page.removeEventListener("pointerleave", leave);
    };
  }, [chip]);
  return { at, away };
}

function useBesidePointer(
  chip: RefObject<HTMLDivElement | null>,
  at: RefObject<PointerAt>,
  content: string,
): void {
  useLayoutEffect(() => {
    if (content !== "" && chip.current) placeBeside(chip.current, at.current);
  }, [chip, at, content]);
}

function chipContent(
  precise: boolean,
  verdict: PlacementVerdict | null,
  lines: ReadonlyArray<PlacementLine>,
  joined: CanvasKeyEntry | null,
): string {
  if (lines.length === 0 && verdict === null) return "";
  const shown = lines.map((line) => [line.text, ...line.badges.map(badgeText)].join(" "));
  return [String(precise), verdict?.word ?? "", ...shown, joined?.label ?? ""].join("\n");
}

function VerdictMark({ accepted }: { readonly accepted: boolean }) {
  return (
    <svg
      className="placement-chip-mark"
      viewBox="0 0 12 12"
      width="12"
      height="12"
      aria-hidden="true"
      focusable="false"
    >
      <path d={accepted ? "M2 6.5 L5 9.5 L10.5 2.5" : "M2.5 2.5 L9.5 9.5 M9.5 2.5 L2.5 9.5"} />
    </svg>
  );
}

function onTime(line: PlacementLine): boolean {
  return !showsLate(line);
}

export function PlacementChip({ snapshot }: { readonly snapshot: EditorSnapshot }) {
  const chip = useRef<HTMLDivElement>(null);
  const feedback = placementFeedback(snapshot);
  const all = feedback?.lines ?? [];
  const late = all.some(showsLate);
  const cueShown = useLateCue(late ? pendingSearch(snapshot) : null);
  const lines = late && !cueShown ? all.filter(onTime) : all;
  const precise = feedback?.mode === "precise";
  const failedPick = snapshot.pickCue?.failed === true;
  const verdict = feedback && !failedPick ? placementVerdict(feedback.tone) : null;
  const joined = heldModelJoin(snapshot);
  const { at, away } = usePointer(chip);
  const empty = lines.length === 0 && verdict === null;
  const hidden = empty || (away && snapshot.hover === null);
  useBesidePointer(chip, at, hidden ? "" : chipContent(precise, verdict, lines, joined));
  return (
    <div
      ref={chip}
      className="placement-chip"
      data-tone={feedback?.tone ?? ""}
      data-mode={feedback?.mode ?? ""}
      hidden={hidden}
      aria-hidden="true"
    >
      {precise && <p className="placement-chip-mode">Precise</p>}
      {verdict && (
        <p className="placement-chip-verdict" data-accepted={verdict.accepted}>
          <VerdictMark accepted={verdict.accepted} />
          {verdict.word}
        </p>
      )}
      {lines.map((line, position) => (
        <p key={`${position} ${line.kind}`} className="placement-chip-line" data-line={line.kind}>
          <span>{line.text}</span>
          {line.badges.map((badge) => (
            <span key={badge.badge} className="placement-chip-badge" data-badge={badge.badge}>
              {badgeText(badge)}
            </span>
          ))}
        </p>
      ))}
      {joined && (
        <p className="placement-chip-line placement-chip-cue" data-line="model-join">
          <CueGlyph cue={joined.cue} />
          <span>{joined.label}</span>
        </p>
      )}
    </div>
  );
}
