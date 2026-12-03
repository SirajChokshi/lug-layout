import {
  LAYOUT_FOCUS,
  type ControlRole,
  type FocusOrigin,
  type IInputController,
  type InputShell,
  type KeyFocus,
  type KeyPress,
} from "@brr/client";
import { useEffect } from "react";
import { LAYOUT_ID } from "./skip-links.tsx";

const INPUT_ROLES: Readonly<Record<string, ControlRole>> = {
  checkbox: "toggle",
  radio: "radio",
  range: "slider",
  button: "button",
  submit: "button",
  reset: "button",
  image: "button",
  color: "button",
  file: "button",
};

const ARIA_ROLES: Readonly<Record<string, ControlRole>> = {
  button: "button",
  menuitem: "button",
  option: "button",
  link: "link",
  checkbox: "toggle",
  switch: "toggle",
  menuitemcheckbox: "toggle",
  radio: "radio",
  menuitemradio: "radio",
  slider: "slider",
  tab: "tab",
};

const DIALOG = '[role="dialog"], [role="alertdialog"], dialog';

export function isTyping(target: EventTarget | null): boolean {
  if (target instanceof HTMLInputElement) return INPUT_ROLES[target.type] === undefined;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  return target instanceof HTMLElement && target.isContentEditable;
}

function controlRole(element: Element): ControlRole | null {
  const aria = element.getAttribute("role");
  if (aria !== null) return ARIA_ROLES[aria] ?? null;
  if (element instanceof HTMLInputElement) return INPUT_ROLES[element.type] ?? null;
  if (element instanceof HTMLButtonElement || element.tagName === "SUMMARY") return "button";
  if (element instanceof HTMLAnchorElement && element.hasAttribute("href")) return "link";
  return null;
}

export function keyFocus(target: EventTarget | null, origin: FocusOrigin): KeyFocus {
  if (!(target instanceof Element) || target.id === LAYOUT_ID) return LAYOUT_FOCUS;
  const inDialog = target.closest(DIALOG) !== null;
  if (isTyping(target)) {
    return { kind: "text", singleLine: target instanceof HTMLInputElement, inDialog };
  }
  const role = controlRole(target);
  return role === null ? LAYOUT_FOCUS : { kind: "control", role, origin, inDialog };
}

const FOCUS_ORIGINS = new WeakMap<Element, FocusOrigin>();

export function focusedByPointer(element: Element): boolean {
  return FOCUS_ORIGINS.get(element) === "pointer";
}

class FocusOrigins {
  private pressing = false;
  private readonly origins = FOCUS_ORIGINS;

  readonly pressStart = (event: PointerEvent): void => {
    this.pressing = true;
    const active = document.activeElement;
    if (active !== null && event.target instanceof Node && active.contains(event.target)) {
      this.origins.set(active, "pointer");
    }
  };

  readonly pressEnd = (): void => {
    setTimeout(() => {
      this.pressing = false;
    }, 0);
  };

  readonly focused = (event: FocusEvent): void => {
    if (event.target instanceof Element) {
      this.origins.set(event.target, this.pressing ? "pointer" : "keyboard");
    }
  };

  of(target: EventTarget | null): FocusOrigin {
    return target instanceof Element ? (this.origins.get(target) ?? "keyboard") : "keyboard";
  }
}

function keyPress(event: KeyboardEvent, origins: FocusOrigins): KeyPress {
  return {
    key: event.key,
    ctrlKey: event.ctrlKey,
    metaKey: event.metaKey,
    shiftKey: event.shiftKey,
    altKey: event.altKey,
    repeat: event.repeat,
    composing: event.isComposing,
    timeStampMs: event.timeStamp,
    focus: keyFocus(event.target, origins.of(event.target)),
  };
}

export function focusLayout(): void {
  document.getElementById(LAYOUT_ID)?.focus({ preventScroll: true });
}

function returnToLayoutAfter(field: EventTarget | null): void {
  setTimeout(() => {
    if (document.activeElement === field) focusLayout();
  }, 0);
}

export function useEditorInput(input: IInputController, shell: InputShell): void {
  useEffect(() => {
    input.setShell(shell);
    return () => input.setShell(null);
  }, [input, shell]);
  useEffect(() => {
    const origins = new FocusOrigins();
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) return;
      const route = input.keyDown(keyPress(event, origins));
      if (route === "editor") event.preventDefault();
      else if (route === "native-then-layout") returnToLayoutAfter(event.target);
    };
    const onKeyUp = (event: KeyboardEvent): void => {
      if (input.keyUp(keyPress(event, origins))) event.preventDefault();
    };
    const onPointer = (event: PointerEvent): void => {
      input.pointerModifiers(event.altKey, event.ctrlKey, isTyping(document.activeElement));
    };
    const onBlur = (): void => input.blur();
    document.addEventListener("pointerdown", origins.pressStart, true);
    document.addEventListener("pointerup", origins.pressEnd, true);
    document.addEventListener("pointercancel", origins.pressEnd, true);
    document.addEventListener("focusin", origins.focused, true);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("pointermove", onPointer, { passive: true });
    window.addEventListener("pointerdown", onPointer, { passive: true });
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("pointerdown", origins.pressStart, true);
      document.removeEventListener("pointerup", origins.pressEnd, true);
      document.removeEventListener("pointercancel", origins.pressEnd, true);
      document.removeEventListener("focusin", origins.focused, true);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("pointermove", onPointer);
      window.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("blur", onBlur);
      input.blur();
    };
  }, [input]);
}
