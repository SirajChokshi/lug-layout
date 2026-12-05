import {
  closesOverlay,
  commandEnabled,
  commandForKey,
  commandSpec,
  holdPlacementModeOverride,
  isFileCommand,
  isPlayCommand,
  isShellCommand,
  isShowcaseCommand,
  runEditorAction,
  runPlayAction,
  type CommandId,
  type FileCommandId,
  type IEditor,
  type IEditorCamera,
  type IHotbar,
  type IShowcase,
  type ITrainPlay,
  type ShellCommandId,
  type ShowcaseCommandId,
} from "@brr/client";
import { useEffect } from "react";

const NON_TEXT_INPUTS = new Set([
  "checkbox",
  "radio",
  "button",
  "submit",
  "reset",
  "range",
  "color",
]);

const ACTIVATED_BY_SPACE = new Set(["checkbox", "radio", "button", "submit", "reset", "color"]);
const ACTIVATED_BY_ENTER = new Set(["button", "submit", "reset", "color"]);
const STEPPED_BY_ARROWS = new Set(["range", "radio"]);

function activatedByKey(target: HTMLElement): boolean {
  return (
    target instanceof HTMLButtonElement ||
    target instanceof HTMLAnchorElement ||
    target.tagName === "SUMMARY" ||
    target.getAttribute("role") === "button" ||
    target.getAttribute("role") === "checkbox"
  );
}

export function controlTakesKey(target: EventTarget | null, key: string): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (key === " ") {
    if (target instanceof HTMLInputElement) return ACTIVATED_BY_SPACE.has(target.type);
    return activatedByKey(target);
  }
  if (key === "Enter") {
    if (target instanceof HTMLInputElement) return ACTIVATED_BY_ENTER.has(target.type);
    return activatedByKey(target);
  }
  if (key.startsWith("Arrow") && target instanceof HTMLInputElement) {
    return STEPPED_BY_ARROWS.has(target.type);
  }
  return false;
}

export function focusedByPointer(target: EventTarget | null): EventTarget | null {
  return target instanceof HTMLElement && !target.matches(":focus-visible") ? target : null;
}

export function spaceStopsTrain(
  target: EventTarget | null,
  key: string,
  running: boolean,
  pointerFocus: EventTarget | null,
): boolean {
  return running && key === " " && target === pointerFocus && controlTakesKey(target, key);
}

export function isTyping(target: EventTarget | null): boolean {
  if (target instanceof HTMLInputElement) return !NON_TEXT_INPUTS.has(target.type);
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  return target instanceof HTMLElement && target.isContentEditable;
}

export interface EditorKeyHandlers {
  readonly play: ITrainPlay;
  readonly showcase: IShowcase;
  readonly hotbar: IHotbar;
  readonly onShellCommand: (id: ShellCommandId) => void;
  readonly onShowcaseCommand: (id: ShowcaseCommandId) => void;
  readonly onFileCommand: (id: FileCommandId) => void;
  readonly overlayOpen: boolean;
  readonly closeOverlay: () => void;
}

export function useEditorKeys(
  editor: IEditor,
  camera: IEditorCamera,
  handlers: EditorKeyHandlers,
): void {
  const {
    play,
    showcase,
    hotbar,
    onShellCommand,
    onShowcaseCommand,
    onFileCommand,
    overlayOpen,
    closeOverlay,
  } = handlers;
  useEffect(() => {
    const enabled = (candidate: CommandId): boolean =>
      commandEnabled(candidate, editor.snapshot(), play.snapshot(), showcase.snapshot().on);
    let pointerFocus: EventTarget | null = null;
    const onFocusIn = (event: FocusEvent): void => {
      pointerFocus = focusedByPointer(event.target);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.isComposing) return;
      const stopWins = spaceStopsTrain(
        event.target,
        event.key,
        play.snapshot().status === "running",
        pointerFocus,
      );
      if (stopWins) event.preventDefault();
      else if (controlTakesKey(event.target, event.key)) return;
      const match = commandForKey(event, isTyping(event.target), enabled);
      if (match === null) return;
      if (event.repeat && commandSpec(match.id).repeats !== true) {
        event.preventDefault();
        return;
      }
      if (isShellCommand(match.id)) {
        event.preventDefault();
        onShellCommand(match.id);
        return;
      }
      if (overlayOpen) {
        event.preventDefault();
        if (closesOverlay(match.id)) closeOverlay();
        return;
      }
      if (!enabled(match.id)) return;
      event.preventDefault();
      if (match.id === "pick-slot") hotbar.pick(match.slot);
      else if (isShowcaseCommand(match.id)) onShowcaseCommand(match.id);
      else if (isFileCommand(match.id)) onFileCommand(match.id);
      else if (isPlayCommand(match.id)) runPlayAction(play, match.id);
      else runEditorAction(editor, camera, match.id, event.timeStamp);
    };
    window.addEventListener("focusin", onFocusIn);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("focusin", onFocusIn);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [
    editor,
    camera,
    play,
    showcase,
    hotbar,
    onShellCommand,
    onShowcaseCommand,
    onFileCommand,
    overlayOpen,
    closeOverlay,
  ]);
  useAltHold(editor, play);
}

const ALT = "Alt";
const ALT_GRAPH = "AltGraph";

function useAltHold(editor: IEditor, play: ITrainPlay): void {
  useEffect(() => {
    let altDown = false;
    const toggles = (): boolean => play.snapshot().status !== "running";
    const hold = (held: boolean): void => holdPlacementModeOverride(editor, held && toggles());
    const placing = (): boolean => editor.snapshot().mode === "place";
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== ALT || event.ctrlKey || isTyping(event.target)) return;
      if (placing()) event.preventDefault();
      altDown = true;
      hold(true);
    };
    const onKeyUp = (event: KeyboardEvent): void => {
      if (event.key !== ALT && event.key !== ALT_GRAPH) return;
      if (altDown && placing()) event.preventDefault();
      altDown = false;
      hold(false);
    };
    const onPointer = (event: PointerEvent): void => {
      altDown = event.altKey && !event.ctrlKey && !isTyping(document.activeElement);
      hold(altDown);
    };
    const release = (): void => {
      altDown = false;
      hold(false);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("pointermove", onPointer, { passive: true });
    window.addEventListener("pointerdown", onPointer, { passive: true });
    window.addEventListener("blur", release);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("pointermove", onPointer);
      window.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("blur", release);
      release();
    };
  }, [editor, play]);
}
