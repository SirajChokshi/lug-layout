import { inject, injectable } from "inversify";
import type { IEditorCamera, WheelInput } from "../camera/editor-camera.ts";
import type { ScreenRect } from "../camera/safe-insets.ts";
import {
  TwoFingerTouch,
  type TwoFingerCamera,
  type TwoFingerGesture,
} from "../camera/two-finger-touch.ts";
import type { PlacementKey } from "@brr/domain";
import { STUD_LDU } from "@brr/math";
import {
  closesOverlay,
  commandActive,
  commandBlocker,
  commandEnabled,
  commandForKey,
  commandsForKey,
  commandSpec,
  drivesHeldPart,
  drivesKeyboardCursor,
  holdsPart,
  holdsPaste,
  isPlayCommand,
  nudgesSelection,
  isShellCommand,
  isShowcaseCommand,
  pickPlacement,
  reportBlockedCommand,
  runEditorAction,
  runPlayAction,
  showKeyboardCursor,
  commandCanWait,
  trackCommandCanWait,
  type CommandId,
  type CommandMatch,
  type CommandSpec,
  type ShellCommandId,
  type ShowcaseCommandId,
} from "../commands/editor-commands.ts";
import type { IHotbar } from "../commands/hotbar.ts";
import type { KeyInput } from "../commands/key-chord.ts";
import type {
  DeferredPointerGesture,
  EditorSnapshot,
  IEditor,
  LayoutEditIntent,
  PlacementCommand,
} from "../edit/editor.ts";
import { holdPlacementModeOverride } from "../edit/placement-mode.ts";
import { tableCursor, type TableCursor } from "../edit/table-tool.ts";
import type { IOutcomes } from "../outcomes/outcome-channel.ts";
import { inPlay, type ITrainPlay } from "../play/train-play.ts";
import { showcaseDrag } from "../showcase/showcase-drag.ts";
import type { IShowcase, PictureScale } from "../showcase/showcase.ts";
import { EDITOR, EDITOR_CAMERA, HOTBAR, OUTCOMES, SHOWCASE, TRAIN_PLAY } from "../tokens.ts";
import { controlOwnsKey, RANGE_KEYS, type KeyFocus } from "./key-focus.ts";

export interface KeyPress extends KeyInput {
  readonly repeat: boolean;
  readonly composing: boolean;
  readonly timeStampMs: number;
  readonly focus: KeyFocus;
}

export type KeyRoute = "editor" | "editor-layout" | "native" | "native-then-layout";

export interface EditPress {
  readonly onLayout: boolean;
  readonly onLockedControl: boolean;
  readonly additive: boolean;
  readonly ndcX: number;
  readonly ndcY: number;
}

export interface PointerInput {
  readonly pointerId: number;
  readonly touch: boolean;
  readonly button: number;
  readonly clientX: number;
  readonly clientY: number;
  readonly ndcX: number;
  readonly ndcY: number;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly timeStampMs: number;
  readonly view: ScreenRect;
}

export type DragKind = "click" | "extend" | "orbit" | "pan" | "tool" | "box" | "move" | "preview";

export type TouchPlacement = "preview" | "fill" | null;
export type TouchDirection = "left" | "right" | "up" | "down";

export type InputMode = "edit" | "play" | "overlay";

export interface Marquee {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export type CanvasCursor = "pick" | "aim" | null;

export type CanvasDrag = DragKind | "two-fingers" | TwoFingerGesture;

export interface InputSnapshot {
  readonly selectingSeveral: boolean;
  readonly cursor: CanvasCursor;
  readonly drag: CanvasDrag | null;
  readonly spaceHeld: boolean;
  readonly marquee: Marquee | null;
  readonly tableCursor: TableCursor | null;
  readonly touchPlacement: TouchPlacement;
}

export interface InputShell {
  runShellCommand(id: ShellCommandId): void;
  savePicture(scale: PictureScale): void;
  overlayOpen(): boolean;
  devCommands(): boolean;
  closeOverlay(): void;
  focusLayout(focused?: () => void): void;
  commitFocusedField?(): void;
}

export type RunnableCommandId = Exclude<CommandId, "pick-slot">;

export interface IInputController {
  subscribe(listener: () => void): () => void;
  snapshot(): InputSnapshot;
  setSelectingSeveral(on: boolean): void;
  mode(): InputMode;
  setShell(shell: InputShell | null): void;
  followingOtherTab(): boolean;
  keyWantsEditing(press: KeyPress): boolean;
  pressIntent(press: EditPress): LayoutEditIntent;
  takeEditing(): Promise<boolean>;
  giveBackEditing(): void;
  keyDown(press: KeyPress): KeyRoute;
  keyUp(press: KeyPress): boolean;
  pointerModifiers(altKey: boolean, ctrlKey: boolean, typing: boolean): void;
  blur(): void;
  pointerDown(pointer: PointerInput): boolean;
  pointerMove(pointer: PointerInput): void;
  pointerUp(pointer: PointerInput, cancelled: boolean, offCanvas?: boolean): void;
  pointerLeave(touch?: boolean): void;
  hover(ndcX: number, ndcY: number): void;
  wheel(input: WheelInput): void;
  pinch(scaleRatio: number): void;
  doubleClick(pointer: PointerInput): void;
  run(id: RunnableCommandId, eventTimeMs: number): void;
  confirmTouchPlacement(eventTimeMs: number): void;
  cancelTouchPlacement(): void;
  adjustTouchPlacement(direction: TouchDirection): void;
  toggleTouchFill(): void;
  pickPlacement(key: PlacementKey): void;
  noteKeyboardActivation(): void;
  forgetKeyboardActivation(): void;
}

const SPACE = " ";
const ENTER = "Enter";
const ESCAPE = "Escape";
const ALT = "Alt";
const ALT_GRAPH = "AltGraph";
const CLICK_SLOP_PX = 4;
const LEFT_BUTTON = 0;
const MIDDLE_BUTTON = 1;
const RIGHT_BUTTON = 2;

const WAITS_BEHIND_QUEUED_EDITS: ReadonlySet<CommandId> = new Set<CommandId>([
  "undo",
  "redo",
  "paste",
]);

const WORLD_SWITCH_COMMANDS: ReadonlySet<CommandId> = new Set<CommandId>([
  "new-world",
  "open-world",
  "show-starters",
  "import-bluebrick",
  "import-world",
  "world-versions",
]);

interface Drag {
  kind: DragKind;
  pending: boolean;
  readonly touch: boolean;
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  readonly startNdcX: number;
  readonly startNdcY: number;
  lastX: number;
  lastY: number;
  lastNdcX: number;
  lastNdcY: number;
  moved: boolean;
  deferred: DeferredPointerGesture | null;
  readonly touchPlacement: "preview" | "fill" | null;
  readonly holdSerial: number;
}

const TOUCH_DIRECTIONS: Readonly<Record<TouchDirection, readonly [number, number]>> = {
  left: [-1, 0],
  right: [1, 0],
  up: [0, -1],
  down: [0, 1],
};

export function holdsTouchPlacement(snapshot: EditorSnapshot): boolean {
  return (
    !snapshot.readOnly &&
    snapshot.opening === null &&
    (holdsPart(snapshot) || (snapshot.mode === "select" && snapshot.gesture?.kind === "paste"))
  );
}

function marqueeOf(drag: Drag, clientX: number, clientY: number): Marquee {
  return {
    left: Math.min(drag.startX, clientX),
    top: Math.min(drag.startY, clientY),
    width: Math.abs(clientX - drag.startX),
    height: Math.abs(clientY - drag.startY),
  };
}

function leavesField(focus: KeyFocus, key: string): boolean {
  if (focus.kind !== "text" || focus.inDialog) return false;
  return key === ESCAPE || (key === ENTER && focus.singleLine);
}

@injectable()
export class InputController implements IInputController {
  private readonly listeners = new Set<() => void>();
  private state: InputSnapshot = {
    selectingSeveral: false,
    cursor: null,
    drag: null,
    spaceHeld: false,
    marquee: null,
    tableCursor: null,
    touchPlacement: null,
  };
  private touchHold = -1;
  private touchMode: EditorSnapshot["mode"] = "select";
  private touchWorld: string | null = null;
  private touchCommit: EditorSnapshot | null = null;
  private shell: InputShell | null = null;
  private drag: Drag | null = null;
  private altDown = false;
  private keyboardPick = false;
  private pasteWaits = false;
  private holdSerial = -1;
  private lastNdcX = 0;
  private lastNdcY = 0;
  private readonly surface = new Float64Array(3);
  private readonly ignoredTouches = new Set<number>();
  private readonly twoFingers: TwoFingerTouch;
  private readonly fingersAnchor = new Float64Array(3);
  private fingersOnSurface = false;
  private readonly panAnchor = new Float64Array(3);
  private panOnSurface = false;

  constructor(
    @inject(EDITOR) private readonly editor: IEditor,
    @inject(EDITOR_CAMERA) private readonly camera: IEditorCamera,
    @inject(TRAIN_PLAY) private readonly play: ITrainPlay,
    @inject(HOTBAR) private readonly hotbar: IHotbar,
    @inject(SHOWCASE) private readonly showcase: IShowcase,
    @inject(OUTCOMES) private readonly outcomes: IOutcomes,
  ) {
    this.holdSerial = editor.snapshot().holdSerial;
    editor.followKeyboardPicks(() => this.keyboardPick);
    editor.subscribe(() => this.heldChanged());
    editor.subscribe(() => this.syncTouchPlacement());
    const view: TwoFingerCamera = {
      twoFingerMove: (move) => this.moveFingers(move),
      orbitRequest: (request) => this.camera.orbitRequest(request),
      snapshot: () => this.camera.snapshot(),
    };
    this.twoFingers = new TwoFingerTouch(view);
    editor.subscribe(() => this.showCursors());
    showcase.subscribe(() => this.showCursors());
    play.subscribe(() => this.showCursors());
    editor.onWorldClosed(() => {
      this.pasteWaits = false;
      this.publish({ selectingSeveral: false });
    });
  }

  setSelectingSeveral(on: boolean): void {
    this.publish({ selectingSeveral: on });
    this.showCursors();
  }

  private selectingSeveral(): boolean {
    if (!this.state.selectingSeveral) return false;
    const snapshot = this.editor.snapshot();
    return (
      snapshot.mode === "select" &&
      snapshot.pendingItem === null &&
      snapshot.gesture?.kind !== "paste" &&
      this.play.snapshot().status === "idle" &&
      !this.viewing()
    );
  }

  private showCursors(): void {
    const cursor = this.cursorFor();
    const table = this.tableCursorFor();
    const selectingSeveral = this.selectingSeveral();
    if (
      cursor === this.state.cursor &&
      table === this.state.tableCursor &&
      selectingSeveral === this.state.selectingSeveral
    ) {
      return;
    }
    this.publish({ cursor, tableCursor: table, selectingSeveral });
  }

  private cursorFor(): CanvasCursor {
    if (this.viewing()) return null;
    const { mode, hoverPick } = this.editor.snapshot();
    if (mode === "select") return hoverPick === null ? null : "pick";
    if (mode === "table") return null;
    return "aim";
  }

  private tableCursorFor(): TableCursor | null {
    if (this.viewing()) return null;
    const { mode, tablePress } = this.editor.snapshot();
    return mode === "table" && tablePress !== null ? tableCursor(tablePress, this.camera) : null;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  snapshot(): InputSnapshot {
    return this.state;
  }

  setShell(shell: InputShell | null): void {
    this.shell = shell;
  }

  private publish(patch: Partial<InputSnapshot>): void {
    const next = { ...this.state, ...patch };
    const { state } = this;
    if (
      next.selectingSeveral === state.selectingSeveral &&
      next.cursor === state.cursor &&
      next.drag === state.drag &&
      next.spaceHeld === state.spaceHeld &&
      next.marquee === state.marquee &&
      next.tableCursor === state.tableCursor &&
      next.touchPlacement === state.touchPlacement
    ) {
      return;
    }
    this.state = next;
    for (const listener of this.listeners) listener();
  }

  mode(): InputMode {
    if (this.shell?.overlayOpen() === true) return "overlay";
    return this.play.snapshot().status === "running" ? "play" : "edit";
  }

  private playing(): boolean {
    return inPlay(this.play.snapshot().status);
  }

  private viewing(): boolean {
    return this.showcase.snapshot().on;
  }

  private enabled(id: CommandId): boolean {
    return commandEnabled(id, this.editor.snapshot(), this.play.snapshot(), this.viewing());
  }

  private defersTrackCommand(id: CommandId): boolean {
    return trackCommandCanWait(
      id,
      this.editor.snapshot(),
      this.play.snapshot(),
      this.viewing(),
      this.editor.layoutWaiting() || this.editor.queuedEditsWaiting?.() === true,
    );
  }

  private commandCanWait(id: CommandId): boolean {
    return commandCanWait(
      id,
      this.editor.snapshot(),
      this.play.snapshot(),
      this.viewing(),
      this.editor.inputWaiting(),
    );
  }

  private keyEnabled(id: CommandId): boolean {
    if (this.enabled(id) || (!drivesKeyboardCursor(id) && this.commandCanWait(id))) return true;
    if (!this.defersTrackCommand(id)) return false;
    return !(id === "extend-preview" && this.enabled("cursor-commit"));
  }

  followingOtherTab(): boolean {
    const snapshot = this.editor.snapshot();
    return (
      snapshot.readOnly &&
      snapshot.status !== "stopped" &&
      snapshot.opening === null &&
      !snapshot.savedElsewhere &&
      !snapshot.world?.partUnread
    );
  }

  takeEditing(): Promise<boolean> {
    return this.editor.takeEditing();
  }

  giveBackEditing(): void {
    this.editor.giveBackEditing();
  }

  pressIntent(press: EditPress): LayoutEditIntent {
    if (!this.followingOtherTab()) return "none";
    if (press.onLockedControl) return "now";
    if (!press.onLayout || press.additive || this.state.spaceHeld || this.playing()) return "none";
    if (this.viewing()) return "none";
    return this.editor.layoutEditIntent(press.ndcX, press.ndcY);
  }

  keyWantsEditing(press: KeyPress): boolean {
    if (press.composing || !this.followingOtherTab()) return false;
    const { focus, key } = press;
    if (focus.kind === "text" || !this.editorTakes(focus, key)) return false;
    const snapshot = this.editor.snapshot();
    const editing = { ...snapshot, readOnly: false };
    const play = this.play.snapshot();
    const match = commandForKey(press, false, (id) =>
      commandEnabled(id, editing, play, this.viewing()),
    );
    if (match === null) return false;
    if (commandBlocker(match.id, editing, play, this.viewing()) !== null) return false;
    if (commandBlocker(match.id, snapshot, play, this.viewing()) !== null) return true;
    return match.id === "delete" && (snapshot.noteTool !== null || snapshot.mode === "table");
  }

  noteKeyboardActivation(): void {
    this.keyboardPick = true;
  }

  forgetKeyboardActivation(): void {
    this.keyboardPick = false;
  }

  private heldChanged(): void {
    const snapshot = this.editor.snapshot();
    if (snapshot.holdSerial === this.holdSerial) return;
    this.holdSerial = snapshot.holdSerial;
    if (!snapshot.holdFromKeyboard) return;
    if (holdsPart(snapshot)) {
      this.keyboardPick = false;
      showKeyboardCursor(this.editor, this.camera);
      const unchanged = this.editor.cursorUnchanged();
      this.shell?.focusLayout(() => {
        if (holdsPart(this.editor.snapshot()) && unchanged()) {
          showKeyboardCursor(this.editor, this.camera);
        }
      });
    } else if (snapshot.mode === "track") {
      this.keyboardPick = false;
      this.shell?.focusLayout();
    }
  }

  keyDown(press: KeyPress): KeyRoute {
    if (press.composing) return "native";
    const { focus, key } = press;
    const typing = focus.kind === "text";
    if (key === ALT) return this.altPressed(press, typing);
    const overlay = this.shell?.overlayOpen() === true;
    const untouched = typing && focus.singleLine && !focus.inDialog && !focus.edited;
    const bound = commandForKey(press, typing, (id) => this.keyEnabled(id), untouched);
    const match =
      bound !== null && (commandSpec(bound.id).dev !== true || this.shell?.devCommands() === true)
        ? bound
        : null;
    const spec = match === null ? null : commandSpec(match.id);
    const takes = this.editorTakes(focus, key);
    const panKey = key === SPACE && !typing && !overlay && takes;
    if (panKey) this.holdSpace(true);
    if (match === null || spec === null || !takes) {
      if (panKey) return "editor";
      return leavesField(focus, key) ? "native-then-layout" : "native";
    }
    if (press.repeat && spec.repeats !== true) return "editor";
    if (isShellCommand(match.id)) {
      this.shell?.runShellCommand(match.id);
      return "editor";
    }
    if (overlay) {
      if (closesOverlay(match.id)) this.shell?.closeOverlay();
      return RANGE_KEYS.has(key) ? "native" : "editor";
    }
    if (
      key === ESCAPE &&
      this.drag?.deferred != null &&
      this.drag.moved &&
      (match.id === "cancel" || match.id === "select-tool")
    ) {
      this.drag.deferred.escape(() => {
        const resolved = commandForKey(press, typing, (id) => this.enabled(id), untouched);
        if (resolved !== null && this.enabled(resolved.id)) {
          this.runMatchNow(resolved, press.timeStampMs);
        }
      });
      return "editor";
    }
    const candidates = commandsForKey(press, typing, untouched);
    if (
      candidates.some(({ id }) => id.startsWith("cursor-")) &&
      this.deferBehindPaste(press, typing, untouched, match)
    ) {
      return "editor";
    }
    const blocked = commandBlocker(
      match.id,
      this.editor.snapshot(),
      this.play.snapshot(),
      this.viewing(),
    );
    const pasteWaits = match.id === "paste" && this.commandCanWait(match.id);
    const waitsItsTurn =
      pasteWaits ||
      (blocked?.status === "no-change" &&
        WAITS_BEHIND_QUEUED_EDITS.has(match.id) &&
        this.editor.queuedEditsWaiting?.() === true);
    const trackWaits = this.defersTrackCommand(match.id);
    const cursorKey = candidates.find(({ id }) => drivesKeyboardCursor(id));
    const deferCursor =
      !trackWaits &&
      cursorKey !== undefined &&
      this.commandCanWait(cursorKey.id) &&
      (this.enabled(cursorKey.id) ||
        candidates.some(({ id }) => nudgesSelection(id)) ||
        this.editor.inputFollows());
    const turns = match.id === "rotate" || match.id === "rotate-back";
    const deferSelection =
      !pasteWaits &&
      !deferCursor &&
      !trackWaits &&
      this.commandCanWait(match.id) &&
      (!turns || blocked !== null);
    const deferTrack =
      !deferSelection &&
      !deferCursor &&
      !pasteWaits &&
      (blocked !== null ? this.keyEnabled(match.id) : candidates.length > 1 && trackWaits);
    const block = waitsItsTurn || deferTrack || deferSelection || deferCursor ? null : blocked;
    if (block !== null) {
      if (!press.repeat) reportBlockedCommand(this.outcomes, match.id, block);
      return panKey || this.claims(focus, key, spec) ? "editor" : "native";
    }
    if (deferSelection || deferCursor || deferTrack) {
      const readLater = (): void => {
        if (!deferSelection) this.editor.updateTrackPreview();
        const resolved = deferSelection
          ? match
          : (commandForKey(press, typing, (id) => this.enabled(id), untouched) ?? match);
        const later = commandBlocker(
          resolved.id,
          this.editor.snapshot(),
          this.play.snapshot(),
          this.viewing(),
        );
        if (later !== null) {
          if (!press.repeat) {
            const original =
              commandBlocker(
                match.id,
                this.editor.snapshot(),
                this.play.snapshot(),
                this.viewing(),
              ) ?? later;
            reportBlockedCommand(this.outcomes, match.id, original);
          }
          return;
        }
        if (resolved.id === "cursor-commit" && holdsPaste(this.editor.snapshot())) {
          this.dropPaste(press.timeStampMs);
        } else this.runMatchNow(resolved, press.timeStampMs);
      };
      if (deferSelection) this.editor.afterInput(readLater);
      else {
        const id = deferCursor ? cursorKey.id : match.id;
        this.editor.inOrder(readLater, false, placementCommand(id, this.editor.snapshot()));
      }
    } else if (!(match.id === "draw-track" && this.editor.snapshot().mode === "track")) {
      this.runMatch(match, press.timeStampMs);
    }
    if (focus.kind === "control" && !focus.inDialog) {
      if (match.id === "paste") return "editor-layout";
      const snapshot = this.editor.snapshot();
      if (
        drivesHeldPart(match.id) &&
        (holdsPart(snapshot) || holdsPaste(snapshot) || snapshot.mode === "track")
      ) {
        return "editor-layout";
      }
    }
    return "editor";
  }

  private deferBehindPaste(
    press: KeyPress,
    typing: boolean,
    untouched: boolean,
    match: CommandMatch,
  ): boolean {
    const drops = press.key === ENTER;
    let resolved: CommandMatch | null = null;
    let runs = false;
    let dropsPaste = false;
    const run = (): void => {
      if (resolved === null) {
        resolved = commandForKey(press, typing, (id) => this.enabled(id), untouched) ?? match;
        runs = this.enabled(resolved.id);
        dropsPaste = resolved.id === "cursor-commit" && holdsPaste(this.editor.snapshot());
      }
      if (!runs) return;
      if (dropsPaste) this.dropPaste(press.timeStampMs);
      else this.runMatchNow(resolved, press.timeStampMs);
    };
    if (this.pasteWaits && this.editor.queuedEditsWaiting?.() !== true) this.pasteWaits = false;
    if (this.pasteWaits) {
      this.editor.inOrder(
        () => {
          if (resolved === null && this.editor.afterWaitingPaste(run, drops)) return;
          run();
        },
        false,
        drops ? "click" : undefined,
      );
      return true;
    }
    return this.editor.afterWaitingPaste(run, drops);
  }

  private editorTakes(focus: KeyFocus, key: string): boolean {
    switch (focus.kind) {
      case "layout":
      case "text":
        return true;
      case "control": {
        if (!controlOwnsKey(focus.role, key)) return true;
        return !focus.inDialog && focus.origin === "pointer";
      }
      default: {
        const unhandled: never = focus;
        throw new Error(`unhandled key focus ${String(unhandled)}`);
      }
    }
  }

  private claims(focus: KeyFocus, key: string, spec: CommandSpec): boolean {
    if (spec.claimsKey === true) return focus.kind !== "text" || spec.whileTyping === true;
    return focus.kind === "control" && controlOwnsKey(focus.role, key);
  }

  keyUp(press: KeyPress): boolean {
    if (press.key === SPACE) this.holdSpace(false);
    if (press.key !== ALT && press.key !== ALT_GRAPH) return false;
    const placing = this.altDown && this.placing();
    this.altDown = false;
    this.holdAlt(false);
    return placing;
  }

  private altPressed(press: KeyPress, typing: boolean): KeyRoute {
    if (press.ctrlKey || typing) return "native";
    this.altDown = true;
    this.holdAlt(true);
    return this.placing() ? "editor" : "native";
  }

  pointerModifiers(altKey: boolean, ctrlKey: boolean, typing: boolean): void {
    this.altDown = altKey && !ctrlKey && !typing;
    this.holdAlt(this.altDown);
  }

  blur(): void {
    this.editor.holdPointer(false);
    this.altDown = false;
    this.holdAlt(false);
    this.holdSpace(false);
  }

  private placing(): boolean {
    return this.editor.snapshot().mode === "place";
  }

  private holdAlt(held: boolean): void {
    holdPlacementModeOverride(this.editor, held && !this.playing());
  }

  private holdSpace(held: boolean): void {
    this.publish({ spaceHeld: held });
  }

  run(id: RunnableCommandId, eventTimeMs: number): void {
    this.runMatch({ id }, eventTimeMs);
  }

  pickPlacement(key: PlacementKey): void {
    pickPlacement(this.editor, this.camera, key);
  }

  private runMatch(match: CommandMatch, eventTimeMs: number): void {
    if (match.id === "save") this.shell?.commitFocusedField?.();
    if (match.id === "export-world" || match.id === "export-ldraw") {
      const status = this.editor.snapshot().status;
      if (status === "stopped" || status === "error") {
        this.runMatchNow(match, eventTimeMs);
        return;
      }
    }
    if (
      this.state.touchPlacement === "preview" &&
      match.id.startsWith("cursor-") &&
      holdsPaste(this.editor.snapshot())
    ) {
      if (match.id === "cursor-commit") {
        this.confirmTouchPlacement(eventTimeMs);
        return;
      }
      this.editor.inOrder(() => {
        if (this.touchCommit !== null) return;
        this.editor.dismissSelectionNotes();
        this.editor.handTouchToKeyboard();
        this.publish({ touchPlacement: null });
      });
      return;
    }
    if (match.id === "cursor-commit" && holdsPaste(this.editor.snapshot())) {
      this.editor.inOrder(() => this.dropPaste(eventTimeMs), false, "click");
      return;
    }
    if (match.id === "paste") {
      this.pasteWaits = true;
      this.editor.inOrder(() => {
        this.pasteWaits = false;
        this.runMatchNow(match, eventTimeMs);
      });
      return;
    }
    const command = placementCommand(match.id, this.editor.snapshot());
    if (command === undefined) {
      this.editor.inOrder(
        () => this.runMatchNow(match, eventTimeMs),
        WORLD_SWITCH_COMMANDS.has(match.id),
      );
      return;
    }
    this.editor.inOrder(() => this.runMatchNow(match, eventTimeMs), false, command);
  }

  private dropPaste(eventTimeMs: number): void {
    this.editor.dismissSelectionNotes();
    this.editor.commitKeyboard(eventTimeMs, () => showKeyboardCursor(this.editor, this.camera));
  }

  private runMatchNow(match: CommandMatch, eventTimeMs: number): void {
    if (match.id === "pick-slot") {
      this.keyboardPick = this.hotbar.snapshot().slots[match.slot] !== undefined;
      this.hotbar.pick(match.slot);
      this.keyboardPick = false;
      return;
    }
    if (isShellCommand(match.id)) {
      this.shell?.runShellCommand(match.id);
      return;
    }
    if (isShowcaseCommand(match.id)) {
      this.runShowcase(match.id);
      return;
    }
    if (isPlayCommand(match.id)) {
      runPlayAction(this.play, match.id);
      return;
    }
    runEditorAction(this.editor, this.camera, match.id, eventTimeMs);
  }

  private runShowcase(id: ShowcaseCommandId): void {
    switch (id) {
      case "toggle-showcase":
        this.showcase.setOn(!this.viewing());
        return;
      case "leave-showcase":
        this.showcase.setOn(false);
        return;
      case "save-picture":
        this.shell?.savePicture(1);
        return;
      case "save-picture-2x":
        this.shell?.savePicture(2);
        return;
      default: {
        const unhandled: never = id;
        throw new Error(`unhandled showcase command ${String(unhandled)}`);
      }
    }
  }

  private dragKindFor(pointer: PointerInput): DragKind {
    const plan = this.camera.snapshot().mode === "plan";
    if (pointer.button === RIGHT_BUTTON) return pointer.shiftKey || plan ? "pan" : "orbit";
    if (pointer.button === MIDDLE_BUTTON || this.state.spaceHeld) return "pan";
    if (pointer.shiftKey) return "extend";
    return "click";
  }

  private touchPlacementFor(pointer: PointerInput): "preview" | "fill" | null {
    if (
      !pointer.touch ||
      this.dragKindFor(pointer) !== "click" ||
      this.playing() ||
      this.viewing() ||
      !holdsTouchPlacement(this.editor.snapshot())
    ) {
      return null;
    }
    return this.state.touchPlacement === "fill" ? "fill" : "preview";
  }

  private rememberTouchPlacement(kind: "preview" | "fill"): void {
    const snapshot = this.editor.snapshot();
    this.touchHold = snapshot.holdSerial;
    this.touchMode = snapshot.mode;
    this.touchWorld = snapshot.world?.id ?? null;
    this.publish({ touchPlacement: kind });
  }

  private showTouchPlacement(pointer: PointerInput): void {
    this.editor.releaseKeyboard();
    if (this.editor.previewTouchPlacement(pointer.ndcX, pointer.ndcY)) {
      this.rememberTouchPlacement("preview");
    } else {
      this.publish({ touchPlacement: null });
    }
  }

  private syncTouchPlacement(): void {
    const current = this.state.touchPlacement;
    if (current === null) return;
    const snapshot = this.editor.snapshot();
    if (
      !holdsTouchPlacement(snapshot) ||
      snapshot.holdSerial !== this.touchHold ||
      snapshot.mode !== this.touchMode ||
      (snapshot.world?.id ?? null) !== this.touchWorld ||
      this.playing() ||
      this.viewing()
    ) {
      this.touchCommit = null;
      this.publish({ touchPlacement: null });
      this.editor.clearTouchPlacement();
      return;
    }
    const before = this.touchCommit;
    if (before !== null && !this.editor.touchPlacementPending()) {
      this.touchCommit = null;
      if (
        snapshot.history !== before.history ||
        snapshot.placements !== before.placements ||
        snapshot.lastUse !== before.lastUse
      ) {
        this.publish({ touchPlacement: null });
        this.editor.clearTouchPlacement();
      }
    }
  }

  confirmTouchPlacement(eventTimeMs: number): void {
    if (
      this.state.touchPlacement !== "preview" ||
      this.touchCommit !== null ||
      this.drag !== null ||
      this.playing() ||
      this.viewing()
    ) {
      return;
    }
    const before = this.editor.snapshot();
    this.touchCommit = before;
    const result = this.editor.confirmTouchPlacement(eventTimeMs);
    if (result === "waiting") {
      this.touchCommit = before;
      return;
    }
    this.touchCommit = null;
    if (result === "placed") this.publish({ touchPlacement: null });
  }

  cancelTouchPlacement(): void {
    this.touchCommit = null;
    this.publish({ touchPlacement: null });
    this.editor.cancelGesture();
    if (this.editor.snapshot().mode !== "select") this.editor.chooseItem(null);
    this.editor.clearTouchPlacement();
  }

  adjustTouchPlacement(direction: TouchDirection): void {
    if (this.state.touchPlacement !== "preview" || this.touchCommit !== null) return;
    const [right, down] = TOUCH_DIRECTIONS[direction];
    const { x, z } = this.camera.groundDirection(right, down);
    const dx = Math.abs(x) >= Math.abs(z) ? Math.sign(x) * STUD_LDU + 0 : 0;
    const dz = Math.abs(x) >= Math.abs(z) ? 0 : Math.sign(z) * STUD_LDU + 0;
    this.editor.adjustTouchPlacement(dx, dz);
  }

  toggleTouchFill(): void {
    if (this.drag !== null || this.touchCommit !== null) return;
    if (this.state.touchPlacement === "fill") {
      this.publish({ touchPlacement: null });
      this.editor.clearTouchPlacement();
      return;
    }
    if (this.editor.snapshot().mode !== "place") return;
    this.editor.clearTouchPlacement();
    this.rememberTouchPlacement("fill");
  }

  pointerDown(pointer: PointerInput): boolean {
    const { button } = pointer;
    if (button !== LEFT_BUTTON && button !== MIDDLE_BUTTON && button !== RIGHT_BUTTON) return false;
    if (pointer.touch && this.ignoresTouch(pointer.pointerId)) return false;
    if (pointer.touch && this.drag?.touch === true) return this.secondFinger(this.drag, pointer);
    if (!pointer.touch) this.releaseTouchPlacement();
    const kind = this.dragKindFor(pointer);
    const touchPlacement = this.touchPlacementFor(pointer);
    const { ndcX, ndcY } = pointer;
    if (kind === "pan") this.grabView(ndcX, ndcY);
    const pending = pointer.touch;
    const editable = kind === "click" && !this.playing() && !this.viewing() && !pending;
    const deferred = editable ? this.editor.deferPointerGesture(ndcX, ndcY) : null;
    const toolDrag = editable && deferred === null && this.editor.dragStart(ndcX, ndcY);
    this.editor.holdPointer(true);
    this.drag = {
      kind: toolDrag ? "tool" : kind,
      deferred,
      pending,
      touch: pointer.touch,
      pointerId: pointer.pointerId,
      startX: pointer.clientX,
      startY: pointer.clientY,
      startNdcX: ndcX,
      startNdcY: ndcY,
      lastX: pointer.clientX,
      lastY: pointer.clientY,
      lastNdcX: ndcX,
      lastNdcY: ndcY,
      moved: false,
      touchPlacement,
      holdSerial: this.editor.snapshot().holdSerial,
    };
    this.publish({ drag: this.drag.kind });
    return true;
  }

  private ignoresTouch(pointerId: number): boolean {
    if (!this.twoFingers.active && !this.ignoredTouches.has(pointerId)) return false;
    this.ignoredTouches.add(pointerId);
    return true;
  }

  private secondFinger(first: Drag, pointer: PointerInput): boolean {
    if (!first.pending) {
      this.ignoredTouches.add(pointer.pointerId);
      return false;
    }
    this.fingersOnSurface = this.editor.surfaceAt(
      (first.lastNdcX + pointer.ndcX) / 2,
      (first.lastNdcY + pointer.ndcY) / 2,
      this.fingersAnchor,
    );
    if (!this.fingersOnSurface) this.anchorOnTarget(this.fingersAnchor);
    this.twoFingers.begin(
      pointer.view,
      first.pointerId,
      first.lastX,
      first.lastY,
      pointer.pointerId,
      pointer.clientX,
      pointer.clientY,
    );
    this.drag = null;
    this.publish({ drag: "two-fingers", marquee: null });
    return true;
  }

  private showTwoFingerGesture(): void {
    const gesture = this.twoFingers.gesture;
    if (gesture !== null && gesture !== this.state.drag) this.publish({ drag: gesture });
  }

  private liftTwoFingers(pointerId: number): void {
    this.twoFingers.decide(this.camera.snapshot().mode === "plan");
    this.showTwoFingerGesture();
    this.ignoredTouches.add(this.twoFingers.otherFinger(pointerId));
    this.twoFingers.end();
    this.publish({ drag: null });
  }

  private releaseTouchPlacement(touch = false): void {
    if (this.state.touchPlacement === null) return;
    this.touchCommit = null;
    this.publish({ touchPlacement: null });
    this.editor.clearTouchPlacement(touch);
  }

  private settleTouch(active: Drag): void {
    active.pending = false;
    if (active.touchPlacement === "preview") {
      active.kind = "preview";
      return;
    }
    if (active.kind !== "click" || this.playing() || this.viewing()) return;
    this.editor.pointerMove(active.startNdcX, active.startNdcY);
    active.deferred = this.editor.deferPointerGesture(active.startNdcX, active.startNdcY);
    if (active.deferred === null && this.editor.dragStart(active.startNdcX, active.startNdcY)) {
      active.kind = "tool";
    }
  }

  private panView(fromNdcX: number, fromNdcY: number, toNdcX: number, toNdcY: number): void {
    this.camera.pan(fromNdcX, fromNdcY, toNdcX, toNdcY, this.panOnSurface ? this.panAnchor : null);
  }

  private grabView(ndcX: number, ndcY: number): void {
    this.panOnSurface = this.editor.surfaceAt(ndcX, ndcY, this.panAnchor);
  }

  private pinchView(scaleRatio: number, ndcX: number, ndcY: number): void {
    const anchored = this.editor.surfaceAt(ndcX, ndcY, this.surface);
    this.camera.pinch(scaleRatio, ndcX, ndcY, anchored ? this.surface : null);
  }

  private moveFingers(move: Float64Array): void {
    this.camera.twoFingerMoveAbout(
      move,
      this.fingersAnchor,
      this.fingersOnSurface ? this.fingersAnchor : null,
    );
  }

  private anchorOnTarget(out: Float64Array): void {
    const view = this.camera.savedView();
    out[0] = view.targetX;
    out[1] = view.targetY;
    out[2] = view.targetZ;
  }

  private orbitView(dxPx: number, dyPx: number): void {
    this.camera.orbit(dxPx, dyPx);
  }

  private startDragging(active: Drag, pointer: PointerInput): void {
    if (this.viewing()) {
      active.kind = showcaseDrag(active.kind === "extend", this.camera.snapshot().mode === "plan");
      if (active.kind === "pan") this.grabView(active.startNdcX, active.startNdcY);
      return;
    }
    if (active.kind === "extend") {
      active.kind = "pan";
      this.grabView(active.startNdcX, active.startNdcY);
      this.panView(active.startNdcX, active.startNdcY, pointer.ndcX, pointer.ndcY);
      return;
    }
    if (this.playing()) return;
    const selectDrag = this.editor.selectDragStart(
      active.startNdcX,
      active.startNdcY,
      pointer.ctrlKey || pointer.metaKey || this.selectingSeveral(),
    );
    if (selectDrag) active.kind = selectDrag;
  }

  pointerMove(pointer: PointerInput): void {
    if (this.twoFingers.holds(pointer.pointerId)) {
      const undecided = this.twoFingers.gesture === null;
      this.twoFingers.move(pointer);
      if (undecided) this.showTwoFingerGesture();
      return;
    }
    if (this.ignoredTouches.has(pointer.pointerId)) return;
    const { ndcX, ndcY } = pointer;
    const active = this.drag?.pointerId === pointer.pointerId ? this.drag : null;
    if (active?.touchPlacement === "preview") {
      this.lastNdcX = ndcX;
      this.lastNdcY = ndcY;
      if (
        !active.moved &&
        Math.hypot(pointer.clientX - active.startX, pointer.clientY - active.startY) > CLICK_SLOP_PX
      ) {
        active.moved = true;
        this.settleTouch(active);
      }
      active.lastX = pointer.clientX;
      active.lastY = pointer.clientY;
      active.lastNdcX = ndcX;
      active.lastNdcY = ndcY;
      if (active.moved && this.touchGestureCurrent(active)) {
        this.showTouchPlacement(pointer);
        this.publish({ drag: "preview", marquee: null });
      }
      return;
    }
    if (!pointer.touch) this.releaseTouchPlacement();
    this.editor.releaseKeyboard();
    this.lastNdcX = ndcX;
    this.lastNdcY = ndcY;
    if (active) {
      const crossing =
        !active.moved &&
        Math.hypot(pointer.clientX - active.startX, pointer.clientY - active.startY) >
          CLICK_SLOP_PX;
      if (crossing) active.moved = true;
      if (crossing && active.pending) this.settleTouch(active);
      if (active.deferred !== null) {
        active.lastX = pointer.clientX;
        active.lastY = pointer.clientY;
        active.lastNdcX = ndcX;
        active.lastNdcY = ndcY;
        this.editor.pointerMove(ndcX, ndcY);
        active.deferred.move(
          ndcX,
          ndcY,
          crossing,
          pointer.ctrlKey || pointer.metaKey || this.selectingSeveral(),
        );
        const resolved = active.deferred.kind();
        this.publish({
          drag: resolved,
          marquee: resolved === "box" ? marqueeOf(active, pointer.clientX, pointer.clientY) : null,
        });
        return;
      }
      if (crossing && (active.kind === "click" || active.kind === "extend")) {
        this.startDragging(active, pointer);
      } else if (active.kind === "orbit") {
        this.orbitView(pointer.clientX - active.lastX, pointer.clientY - active.lastY);
      } else if (active.kind === "pan") {
        this.panView(active.lastNdcX, active.lastNdcY, ndcX, ndcY);
      }
      active.lastX = pointer.clientX;
      active.lastY = pointer.clientY;
      active.lastNdcX = ndcX;
      active.lastNdcY = ndcY;
    }
    this.editor.pointerMove(ndcX, ndcY);
    if (!active) return;
    if (active.kind === "tool") this.editor.dragMove(ndcX, ndcY);
    if (active.kind === "box" || active.kind === "move") this.editor.selectDragMove(ndcX, ndcY);
    this.publish({
      drag: active.kind,
      marquee: active.kind === "box" ? marqueeOf(active, pointer.clientX, pointer.clientY) : null,
    });
  }

  pointerUp(pointer: PointerInput, cancelled: boolean, offCanvas = false): void {
    this.editor.holdPointer(false);
    if (this.twoFingers.holds(pointer.pointerId)) {
      this.liftTwoFingers(pointer.pointerId);
      return;
    }
    if (this.ignoredTouches.delete(pointer.pointerId)) return;
    const finished = this.drag;
    if (!finished || finished.pointerId !== pointer.pointerId) return;
    this.drag = null;
    this.publish({ drag: null, marquee: null });
    if (cancelled) {
      if (finished.deferred !== null) finished.deferred.abandon();
      else this.abandonDrag(finished.kind);
      return;
    }
    if (finished.touchPlacement !== null) {
      if (!this.touchGestureCurrent(finished)) return;
      if (finished.touchPlacement === "preview" || !finished.moved) {
        this.showTouchPlacement(pointer);
        return;
      }
      if (finished.kind === "tool") {
        if (this.editor.endTouchFill(pointer.ndcX, pointer.ndcY, pointer.timeStampMs)) {
          this.rememberTouchPlacement("preview");
        } else {
          this.releaseTouchPlacement(true);
        }
        return;
      }
      this.showTouchPlacement(pointer);
      return;
    }
    if (finished.pending) this.settleTouch(finished);
    const { ndcX, ndcY, timeStampMs } = pointer;
    if (finished.deferred !== null) {
      if (finished.moved || !this.selectingSeveral()) {
        finished.deferred.end(ndcX, ndcY, timeStampMs, finished.moved, offCanvas);
        return;
      }
      finished.deferred.abandon();
    }
    if (finished.kind === "tool") {
      this.editor.dragEnd(ndcX, ndcY, timeStampMs);
      return;
    }
    if (finished.kind === "box" || finished.kind === "move") {
      if (offCanvas && finished.kind === "move") this.editor.cancelGesture();
      else this.editor.selectDragEnd(ndcX, ndcY, timeStampMs);
      return;
    }
    if ((finished.kind !== "click" && finished.kind !== "extend") || finished.moved) return;
    if (this.playing()) {
      this.play.click(ndcX, ndcY);
      return;
    }
    if (this.viewing()) return;
    if (finished.kind === "extend" || this.selectingSeveral()) {
      this.editor.afterInput(() => this.editor.toggleSelected(ndcX, ndcY));
    } else this.editor.click(ndcX, ndcY, timeStampMs);
  }

  private touchGestureCurrent(drag: Drag): boolean {
    const snapshot = this.editor.snapshot();
    return (
      holdsTouchPlacement(snapshot) &&
      snapshot.holdSerial === drag.holdSerial &&
      this.touchCommit === null &&
      !this.playing() &&
      !this.viewing()
    );
  }

  private abandonDrag(kind: DragKind): void {
    if (kind === "tool") this.editor.dragCancel();
    else if (kind === "box" || kind === "move") this.editor.cancelGesture();
  }

  pointerLeave(touch = false): void {
    if (this.state.touchPlacement === "preview") return;
    this.editor.pointerLeave(touch);
  }

  hover(ndcX: number, ndcY: number): void {
    this.editor.releaseKeyboard();
    this.lastNdcX = ndcX;
    this.lastNdcY = ndcY;
    this.editor.pointerMove(ndcX, ndcY);
  }

  wheel(input: WheelInput): void {
    const anchored = this.editor.surfaceAt(input.ndcX, input.ndcY, this.surface);
    this.camera.wheel(input, anchored ? this.surface : null);
    this.hover(input.ndcX, input.ndcY);
  }

  pinch(scaleRatio: number): void {
    if (this.twoFingers.active) return;
    this.pinchView(scaleRatio, this.lastNdcX, this.lastNdcY);
    if (this.state.touchPlacement !== "preview") {
      this.editor.pointerMove(this.lastNdcX, this.lastNdcY);
    }
  }

  doubleClick(pointer: PointerInput): void {
    if (this.playing() || this.viewing() || this.selectingSeveral()) return;
    const { ndcX, ndcY, shiftKey } = pointer;
    this.editor.afterInput(() => {
      const path = this.editor.selectTrackPath(ndcX, ndcY, shiftKey ? "network" : "run");
      if (!path && !shiftKey) this.editor.selectPiece(ndcX, ndcY);
    });
  }
}

function placementCommand(id: CommandId, snapshot: EditorSnapshot): PlacementCommand | undefined {
  switch (id) {
    case "cancel":
    case "select-tool":
      return "cancel";
    case "undo":
    case "redo":
      return "history";
    case "draw-track":
    case "measure":
    case "draw-tables":
    case "zone-tool":
    case "label-tool":
    case "ruler-tool":
    case "legend-tool":
      return id === "draw-track" || !commandActive(id, snapshot) ? "tool" : undefined;
    case "cursor-commit":
      return "click";
    default:
      return drivesKeyboardCursor(id) ? "cursor" : undefined;
  }
}
