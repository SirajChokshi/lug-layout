import {
  LAYOUT_FOCUS,
  type ControlRole,
  type FocusOrigin,
  type IEditor,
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

function heldSignature(editor: IEditor): string {
  const { mode, activeItem, track } = editor.snapshot();
  return `${mode}|${activeItem ?? ""}|${track?.held?.item ?? ""}`;
}

function holdsPlaceable(editor: IEditor): boolean {
  const { mode, track } = editor.snapshot();
  return mode === "place" || (mode === "track" && track?.held != null);
}

class KeyboardPick {
  private before: string | null = null;
  constructor(
    private readonly editor: IEditor,
    private readonly input: IInputController,
  ) {}

  arm(target: EventTarget | null, key: string): void {
    if (key !== ENTER_KEY && key !== SPACE_KEY) {
      if (!MODIFIER_KEYS.has(key)) this.before = null;
      return;
    }
    if (!(target instanceof Element) || target.id === LAYOUT_ID || target === document.body) {
      return;
    }
    this.before = heldSignature(this.editor);
  }

  disarm(): void {
    this.before = null;
  }

  private readonly settle = (): void => {
    if (this.before === null || !holdsPlaceable(this.editor)) return;
    if (heldSignature(this.editor) === this.before) return;
    const active = document.activeElement;
    if (active?.closest(DIALOG) || isTyping(active)) return;
    this.before = null;
    focusLayout();
    this.input.showKeyboardCursor();
  };

  readonly settleSoon = (): void => {
    if (this.before !== null) setTimeout(this.settle, 0);
  };
}

export function useEditorInput(input: IInputController, shell: InputShell, editor: IEditor): void {
  useEffect(() => {
    input.setShell(shell);
    return () => input.setShell(null);
  }, [input, shell]);
  useEffect(() => {
    const origins = new FocusOrigins();
    const pick = new KeyboardPick(editor, input);
    const unsubscribe = editor.subscribe(pick.settleSoon);
    const onKeyDown = (event: KeyboardEvent): void => {
      pick.arm(event.target, event.key);
      if (event.defaultPrevented) return;
      const route = input.keyDown(keyPress(event, origins));
      if (route === "editor") event.preventDefault();
      else if (route === "editor-layout") {
        event.preventDefault();
        focusLayout();
      } else if (route === "native-then-layout") returnToLayoutAfter(event.target);
      pick.settleSoon();
    };
    const onKeyUp = (event: KeyboardEvent): void => {
      if (input.keyUp(keyPress(event, origins))) event.preventDefault();
    };
    const onPointer = (event: PointerEvent): void => {
      if (event.type === "pointerdown") pick.disarm();
      input.pointerModifiers(event.altKey, event.ctrlKey, isTyping(document.activeElement));
    };
    const onBlur = (): void => input.blur();
    document.addEventListener("click", pick.settleSoon, true);
    document.addEventListener("focusin", pick.settleSoon, true);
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
      document.removeEventListener("click", pick.settleSoon, true);
      document.removeEventListener("focusin", pick.settleSoon, true);
      unsubscribe();
      pick.disarm();
      input.blur();
    };
  }, [input, editor]);
}
