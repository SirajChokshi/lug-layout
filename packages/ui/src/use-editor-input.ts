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
  menuitemcheckbox: "button",
  radio: "radio",
  menuitemradio: "button",
  slider: "slider",
  tab: "tab",
};

const DIALOG = '[role="dialog"], [role="alertdialog"], dialog';

function isTyping(target: EventTarget | null): boolean {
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

function keyFocus(target: EventTarget | null, origin: FocusOrigin): KeyFocus {
  if (!(target instanceof Element) || target.id === LAYOUT_ID) return LAYOUT_FOCUS;
  const inDialog = target.closest(DIALOG) !== null;
  if (isTyping(target)) {
    return { kind: "text", singleLine: target instanceof HTMLInputElement, inDialog };
  }
  const role = controlRole(target);
  return role === null ? LAYOUT_FOCUS : { kind: "control", role, origin, inDialog };
}

function popupOf(control: Element): Element | null {
  const id = control.getAttribute("aria-controls");
  return id === null ? null : document.getElementById(id);
}

const FOCUS_ORIGINS = new WeakMap<Element, FocusOrigin>();

export function focusedByPointer(element: Element): boolean {
  return FOCUS_ORIGINS.get(element) === "pointer";
}

class FocusOrigins {
  private pressed: Node | null = null;
  private readonly origins = FOCUS_ORIGINS;

  readonly pressStart = (event: PointerEvent): void => {
    this.pressed = event.target instanceof Node ? event.target : null;
    const active = document.activeElement;
    if (active !== null && this.pressed !== null && active.contains(this.pressed)) {
      this.origins.set(active, "pointer");
    }
  };

  readonly pressEnd = (): void => {
    setTimeout(() => {
      this.pressed = null;
    }, 0);
  };

  readonly focused = (event: FocusEvent): void => {
    if (event.target instanceof Element) {
      this.origins.set(event.target, this.pressedOn(event.target) ? "pointer" : "keyboard");
    }
  };

  private pressedOn(target: Element): boolean {
    const pressed = this.pressed;
    if (pressed === null) return false;
    if (target.contains(pressed) || popupOf(target)?.contains(pressed) === true) return true;
    const label = pressed instanceof Element ? pressed.closest("label") : null;
    return label !== null && label.control === target;
  }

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

const ENTER_KEY = "Enter";
const SPACE_KEY = " ";
const MODIFIER_KEYS: ReadonlySet<string> = new Set(["Shift", "Control", "Meta", "Alt"]);
const DIGIT = /^[1-9]$/u;

let layoutFocusOwed: (() => void) | null = null;

export function focusLayoutSoon(focused?: () => void): void {
  layoutFocusOwed = focused ?? noFollowUp;
  setTimeout(payLayoutFocus, 0);
}

function noFollowUp(): void {}

function payLayoutFocus(): void {
  const focused = layoutFocusOwed;
  if (focused === null) return;
  const active = document.activeElement;
  if (active?.closest(DIALOG) || isTyping(active)) return;
  layoutFocusOwed = null;
  focusLayout();
  focused();
}

function commitFocusedField(): void {
  const field = document.activeElement;
  if (
    (!(field instanceof HTMLInputElement) && !(field instanceof HTMLTextAreaElement)) ||
    !isTyping(field)
  )
    return;
  const start = field.selectionStart;
  const end = field.selectionEnd;
  const direction = field.selectionDirection;
  const path: Array<{ readonly parent: Element; readonly index: number }> = [];
  for (let node: Element = field; node.parentElement !== null; node = node.parentElement) {
    path.push({
      parent: node.parentElement,
      index: Array.from(node.parentElement.children).indexOf(node),
    });
  }
  const restore = (target: HTMLInputElement | HTMLTextAreaElement): void => {
    target.focus({ preventScroll: true });
    if (start !== null && end !== null) {
      target.setSelectionRange(start, end, direction ?? "none");
    }
  };
  field.blur();
  if (field.isConnected && document.activeElement === document.body) restore(field);
  setTimeout(() => {
    if (field.isConnected || document.activeElement !== document.body) return;
    const surviving = path.findIndex(({ parent }) => parent.isConnected);
    if (surviving < 0) return;
    let replacement: Element | undefined = path[surviving]?.parent;
    for (let i = surviving; i >= 0; i--) {
      const index = path[i]?.index;
      replacement = index === undefined ? undefined : replacement?.children[index];
    }
    if (
      (replacement instanceof HTMLInputElement || replacement instanceof HTMLTextAreaElement) &&
      replacement.tagName === field.tagName &&
      replacement.className === field.className &&
      isTyping(replacement)
    ) {
      restore(replacement);
    } else if (replacement instanceof HTMLButtonElement) {
      replacement.focus({ preventScroll: true });
    }
  }, 0);
}

export function useEditorInput(input: IInputController, shell: InputShell): void {
  useEffect(() => {
    input.setShell({ ...shell, commitFocusedField });
    return () => input.setShell(null);
  }, [input, shell]);
  useEffect(() => {
    const origins = new FocusOrigins();
    let activation: Element | null = null;
    let chooserFromKeyboard = false;
    const forget = (): void => {
      activation = null;
      input.forgetKeyboardActivation();
    };
    const expire = (): void => {
      if (activation !== null && !chooserFromKeyboard) forget();
    };
    const onKeyIntent = (event: KeyboardEvent): void => {
      const { key, target } = event;
      if (MODIFIER_KEYS.has(key) || DIGIT.test(key)) return;
      const onControl =
        target instanceof Element && target.id !== LAYOUT_ID && target !== document.body;
      if ((key === ENTER_KEY || key === SPACE_KEY) && onControl) {
        activation = target;
        input.noteKeyboardActivation();
        if (key === ENTER_KEY) setTimeout(expire, 0);
      } else {
        layoutFocusOwed = null;
        chooserFromKeyboard = false;
        forget();
      }
    };
    const onActivationDone = (event: Event): void => {
      const target = event.target;
      if (target instanceof HTMLInputElement && target.type === "file") {
        if (event.type === "click") chooserFromKeyboard = activation !== null;
        else if (event.type === "change") {
          if (chooserFromKeyboard) input.noteKeyboardActivation();
          else forget();
          chooserFromKeyboard = false;
        } else {
          chooserFromKeyboard = false;
          forget();
        }
        return;
      }
      if (activation !== null) setTimeout(expire, 0);
    };
    const onDrop = (): void => {
      chooserFromKeyboard = false;
      forget();
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) return;
      const route = input.keyDown(keyPress(event, origins));
      if (route === "editor") event.preventDefault();
      else if (route === "editor-layout") {
        event.preventDefault();
        focusLayout();
      } else if (route === "native-then-layout") returnToLayoutAfter(event.target);
    };
    const onKeyUp = (event: KeyboardEvent): void => {
      if (input.keyUp(keyPress(event, origins))) event.preventDefault();
      if (event.key === SPACE_KEY && activation !== null) setTimeout(expire, 0);
    };
    const onPointer = (event: PointerEvent): void => {
      if (event.type === "pointerdown") {
        layoutFocusOwed = null;
        chooserFromKeyboard = false;
        forget();
      }
      input.pointerModifiers(event.altKey, event.ctrlKey, isTyping(document.activeElement));
    };
    const onFocusLater = (): void => {
      if (layoutFocusOwed !== null) setTimeout(payLayoutFocus, 0);
    };
    const onBlur = (): void => input.blur();
    window.addEventListener("keydown", onKeyIntent, true);
    document.addEventListener("click", onActivationDone, true);
    document.addEventListener("change", onActivationDone, true);
    document.addEventListener("cancel", onActivationDone, true);
    document.addEventListener("drop", onDrop, true);
    document.addEventListener("focusin", onFocusLater, true);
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
      window.removeEventListener("keydown", onKeyIntent, true);
      document.removeEventListener("click", onActivationDone, true);
      document.removeEventListener("change", onActivationDone, true);
      document.removeEventListener("cancel", onActivationDone, true);
      document.removeEventListener("drop", onDrop, true);
      document.removeEventListener("focusin", onFocusLater, true);
      layoutFocusOwed = null;
      input.blur();
    };
  }, [input]);
}
