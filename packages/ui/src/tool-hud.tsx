import {
  altKeyName,
  commandSpec,
  hotbarView,
  PINNED_SLOTS,
  toolHints,
  TOOL_TIP_TEXTS,
  toolTipId,
  type EditorSnapshot,
  type IEditorCamera,
  type HotbarSlotView,
  type IEditor,
  type IHotbar,
  type IOutcomes,
  type IPaletteThumbnails,
  type IToolTips,
  type PlaySnapshot,
  type ShellMode,
  type ToolHint,
  type ToolHintView,
  type ToolSpeech,
} from "@brr/client";
import type { ShellSnapshot } from "./use-editor.ts";
import {
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from "react";
import { Icon } from "./icons/icon.tsx";
import { Chord, PLATFORM } from "./keys.tsx";
import { pendingSearch, useLateCue, useSteadySpeech } from "./late-cue.ts";
import { NumberedCaption } from "./numbered-caption.tsx";
import { OutcomeLine } from "./outcome-line.tsx";
import { VersionLegend } from "./version-legend.tsx";
import { PriorityThumbnail, ThumbnailsContext } from "./thumbnail.tsx";
import { useKeptHotbar } from "./use-hotbar.ts";
import { useCameraSnapshot } from "./view-controls.tsx";

interface ToolStatusProps {
  readonly snapshot: EditorSnapshot;
  readonly play: PlaySnapshot;
  readonly shellMode: ShellMode;
  readonly toolTips: IToolTips;
  readonly welcomeOpen: boolean;
  readonly camera: IEditorCamera;
  readonly onTryAgain: () => void;
  readonly onToggleSeated: () => void;
}

interface HotbarDockProps {
  readonly thumbnails: IPaletteThumbnails | null;
  readonly editor: Pick<IEditor, "compareWithVersion" | "comparison">;
  readonly snapshot: ShellSnapshot;
  readonly hotbar: IHotbar;
  readonly outcomes: IOutcomes;
  readonly shellMode: ShellMode;
  readonly driving: ReactNode;
}

interface HotbarSlotsProps {
  readonly snapshot: ShellSnapshot;
  readonly hotbar: IHotbar;
  readonly slots: ReadonlyArray<HotbarSlotView>;
}

interface SlotButtonProps {
  readonly slot: HotbarSlotView;
  readonly keyLabel: string;
  readonly pressed: boolean;
  readonly disabled: boolean;
  readonly onPick: () => void;
}

const SHAPE_PX = 22;
const MIN_SHAPE_PX = 6;

function hintKey(hint: ToolHint): string {
  switch (hint.kind) {
    case "key":
      return hint.command;
    case "gesture":
      return hint.gesture;
    case "hold-alt":
      return hint.kind;
    default: {
      const unhandled: never = hint;
      throw new Error(`unhandled hint ${String(unhandled)}`);
    }
  }
}

function HintInput({ hint }: { readonly hint: ToolHint }) {
  switch (hint.kind) {
    case "gesture":
      return <span className="tool-gesture">{hint.gesture}</span>;
    case "hold-alt":
      return (
        <span className="chord">
          <span className="tool-gesture">{hint.held ? "Release" : "Hold"}</span>
          <kbd>{altKeyName(PLATFORM)}</kbd>
        </span>
      );
    case "key": {
      const [chord] = commandSpec(hint.command).keys;
      return chord ? <Chord chord={chord} /> : null;
    }
    default: {
      const unhandled: never = hint;
      throw new Error(`unhandled hint ${String(unhandled)}`);
    }
  }
}

interface PlacementSpeechProps {
  readonly speech: ToolSpeech | null;
  readonly busy: boolean;
}

function PlacementSpeech({ speech, busy }: PlacementSpeechProps) {
  const verdict = useSteadySpeech(speech?.verdict ?? null);
  const turn = useSteadySpeech(speech?.turn ?? null);
  return (
    <>
      <span
        className="tool-speech"
        data-speech="verdict"
        role="status"
        aria-live="polite"
        aria-atomic="true"
        aria-busy={busy}
      >
        {verdict}
      </span>
      <span
        className="tool-speech"
        data-speech="turn"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {turn}
      </span>
    </>
  );
}

function shownDetail(view: ToolHintView, cued: boolean): string | null {
  if (view.detail === null || view.waiting === null || !cued) return view.detail;
  return `${view.detail} · ${view.waiting}`;
}

function shapeSide(share: number): number {
  return Math.max(MIN_SHAPE_PX, Math.round(SHAPE_PX * share));
}

function shapeStyle({ footprint, color }: HotbarSlotView): CSSProperties {
  const size = footprint
    ? { width: shapeSide(footprint.wideShare), height: shapeSide(footprint.deepShare) }
    : { width: SHAPE_PX, height: SHAPE_PX };
  return color === null ? size : { ...size, background: color };
}

function SlotButton({ slot, keyLabel, pressed, disabled, onPick }: SlotButtonProps) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (pressed) ref.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [pressed]);
  const { footprint } = slot;
  return (
    <button
      ref={ref}
      type="button"
      className="hotbar-slot"
      data-item={slot.pick}
      data-catalog-item={slot.item}
      aria-pressed={pressed}
      title={slot.label}
      disabled={disabled}
      onClick={onPick}
    >
      {slot.sketch === null ? (
        <PriorityThumbnail
          item={{ id: slot.pick, thumbnail: slot.thumbnail }}
          fallback={<span className="hotbar-shape" style={shapeStyle(slot)} />}
        />
      ) : (
        <img className="hotbar-sketch" src={slot.sketch} alt="" />
      )}
      <span className="hotbar-size" aria-hidden="true">
        {footprint?.sizeLabel ?? ""}
      </span>
      <span className="hotbar-caption">
        <NumberedCaption text={slot.caption} number={slot.captionNumber} />
      </span>
      <span className="visually-hidden">slot</span>
      <span className="hotbar-key">{keyLabel}</span>
    </button>
  );
}

function pinTitle(slot: HotbarSlotView, pinnedHere: number): string {
  if (slot.pinned) return `Unpin ${slot.label}`;
  if (slot.pinnable) return `Pin ${slot.label}`;
  const elsewhere = PINNED_SLOTS - pinnedHere;
  const missing = elsewhere > 0 ? `, ${elsewhere} not in this world` : "";
  return `${PINNED_SLOTS} slots pinned${missing}`;
}

function PinButton({
  slot,
  pinnedHere,
  onToggle,
}: {
  readonly slot: HotbarSlotView;
  readonly pinnedHere: number;
  readonly onToggle: () => void;
}) {
  return (
    <button
      type="button"
      className="hotbar-pin"
      aria-pressed={slot.pinned}
      aria-label={`Pin ${slot.label}`}
      title={pinTitle(slot, pinnedHere)}
      disabled={!slot.pinnable}
      onClick={onToggle}
    >
      <Icon name={slot.pinned ? "pin" : "pin-off"} />
    </button>
  );
}

function HotbarSlots({ snapshot, hotbar, slots }: HotbarSlotsProps) {
  const { keys } = commandSpec("pick-slot");
  const pinnedHere = slots.filter((slot) => slot.pinned).length;
  return (
    <ol className="hotbar" aria-label="Hotbar">
      {slots.map((slot, index) => (
        <li key={slot.item} data-pinned={slot.pinned}>
          <SlotButton
            slot={slot}
            keyLabel={keys[index]?.key ?? ""}
            pressed={snapshot.activeItem === slot.pick}
            disabled={snapshot.readOnly}
            onPick={() => hotbar.pick(index)}
          />
          <PinButton slot={slot} pinnedHere={pinnedHere} onToggle={() => hotbar.togglePin(index)} />
        </li>
      ))}
    </ol>
  );
}

function UnreachableBundle({
  error,
  onTryAgain,
}: {
  readonly error: string | null;
  readonly onTryAgain: () => void;
}) {
  return (
    <div className="tool-start-failure">
      <button type="button" data-action="try-again" onClick={onTryAgain}>
        Try again
      </button>
      {error !== null && (
        <details className="tool-start-detail">
          <summary>Details</summary>
          <p>{error}</p>
        </details>
      )}
    </div>
  );
}

function ReloadPage({ error }: { readonly error: string | null }) {
  return (
    <div className="tool-start-failure">
      <button type="button" data-action="reload" onClick={() => window.location.reload()}>
        Reload
      </button>
      {error !== null && (
        <details className="tool-start-detail">
          <summary>Details</summary>
          <p>{error}</p>
        </details>
      )}
    </div>
  );
}

function useToolTip(
  toolTips: IToolTips,
  snapshot: Pick<EditorSnapshot, "mode" | "armedTable">,
  shellMode: ShellMode,
  ready: boolean,
): string | null {
  const tool = toolTipId(snapshot, shellMode);
  const shown = useSyncExternalStore(
    (listener) => toolTips.subscribe(listener),
    () => toolTips.shown(),
  );
  useEffect(() => {
    if (ready) toolTips.enter(tool);
  }, [toolTips, tool, ready]);
  return ready && shown === tool ? TOOL_TIP_TEXTS[tool] : null;
}

export function ToolStatus({
  snapshot,
  play,
  shellMode,
  toolTips,
  welcomeOpen,
  camera,
  onTryAgain,
  onToggleSeated,
}: ToolStatusProps) {
  const { mode: viewMode } = useCameraSnapshot(camera);
  const view = toolHints(snapshot, play, shellMode, viewMode);
  const cued = useLateCue(view.waiting === null ? null : pendingSearch(snapshot));
  const detail = shownDetail(view, cued);
  const title = detail === null ? view.title : `${view.title} · ${detail}`;
  const tip = useToolTip(
    toolTips,
    snapshot,
    shellMode,
    snapshot.status === "ready" && !welcomeOpen,
  );
  return (
    <>
      <div className="tool-hud" data-tone={view.tone}>
        <div className="tool-status">
          <span
            className="tool-title"
            role="status"
            aria-live={view.speech === null ? "polite" : "off"}
            title={title}
          >
            <span className="tool-name">{view.title}</span>
            {detail !== null && <span className="tool-detail">{detail}</span>}
            {view.spot !== undefined && <span className="visually-hidden"> {view.spot}</span>}
          </span>
          {snapshot.status === "error" && snapshot.startNotice === "unreachable" && (
            <UnreachableBundle error={snapshot.error} onTryAgain={onTryAgain} />
          )}
          {snapshot.status === "error" && snapshot.startNotice !== "unreachable" && (
            <ReloadPage error={snapshot.error} />
          )}
          {snapshot.status === "stopped" && <ReloadPage error={null} />}
        </div>
        {tip !== null && (
          <span className="tool-first-tip" data-tool-tip="">
            <span className="tool-first-tip-text" aria-hidden="true">
              {tip}
            </span>
            <button
              type="button"
              className="tool-first-tip-done"
              onClick={() => toolTips.dismiss()}
            >
              Got it
            </button>
          </span>
        )}
        {snapshot.mode === "place" &&
          snapshot.heldPose !== null &&
          !snapshot.readOnly &&
          shellMode !== "play" && (
            <button
              type="button"
              className="tool-pose"
              data-action="toggle-seated"
              aria-pressed={snapshot.heldPose === "seated"}
              onClick={onToggleSeated}
            >
              {snapshot.heldPose === "seated" ? "Stand up" : "Sit down"}
            </button>
          )}
        {view.hints.length > 0 && (
          <ul className="tool-hints" aria-live={view.speech === null ? "polite" : "off"}>
            {view.hints.map((hint) => (
              <li key={hintKey(hint)} data-hint={hintKey(hint)}>
                <HintInput hint={hint} />
                <span>{hint.text}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <span className="tool-speech" data-speech="tip" role="status" aria-live="polite">
        {tip}
      </span>
      <PlacementSpeech speech={view.speech} busy={view.busy} />
    </>
  );
}

export function ToolTip({
  snapshot,
  shellMode,
  toolTips,
  welcomeOpen,
}: Pick<ToolStatusProps, "snapshot" | "shellMode" | "toolTips" | "welcomeOpen">) {
  const tip = useToolTip(
    toolTips,
    snapshot,
    shellMode,
    snapshot.status === "ready" && !welcomeOpen,
  );
  if (tip === null) return null;
  return (
    <div className="tool-first-tip" data-tool-tip="">
      <span className="tool-first-tip-text" aria-hidden="true">
        {tip}
      </span>
      <button type="button" className="tool-first-tip-done" onClick={() => toolTips.dismiss()}>
        Got it
      </button>
    </div>
  );
}

export function HotbarDock({
  thumbnails,
  editor,
  snapshot,
  hotbar,
  outcomes,
  shellMode,
  driving,
}: HotbarDockProps) {
  const kept = useKeptHotbar(hotbar);
  const slots = useMemo(() => hotbarView(kept, snapshot.catalog), [kept, snapshot.catalog]);
  return (
    <section aria-label="Tool">
      {editor.comparison !== null && shellMode !== "play" && (
        <VersionLegend editor={editor} comparison={editor.comparison} />
      )}
      <OutcomeLine outcomes={outcomes} />
      <div className="hotbar-dock" hidden={shellMode === "play" ? !driving : slots.length === 0}>
        {shellMode === "play" ? (
          driving
        ) : (
          <ThumbnailsContext value={thumbnails}>
            <HotbarSlots snapshot={snapshot} hotbar={hotbar} slots={slots} />
          </ThumbnailsContext>
        )}
      </div>
    </section>
  );
}
