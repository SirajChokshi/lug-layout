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
import { carriesFiles } from "./model-files.ts";
import { carriesPaletteItem } from "./palette-drag.ts";
import { LAYOUT_ID } from "./skip-links.tsx";
import { tabStops } from "./tab-stops.ts";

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

export function isTyping(target: EventTarget | null): boolean {
  if (target instanceof HTMLInputElement) return INPUT_ROLES[target.type] === undefined;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  return target instanceof HTMLElement && target.isContentEditable;
}

function controlRole(element: Element): ControlRole | null {
  const aria = element.getAttribute("role");
  if (aria !== null) {
    const role = ARIA_ROLES[aria] ?? null;
    if (!(element instanceof HTMLButtonElement)) return role;
    if (role === "radio") return "radio-button";
    return role === "toggle" ? "button" : role;
  }
  if (element instanceof HTMLInputElement) return INPUT_ROLES[element.type] ?? null;
  if (element instanceof HTMLButtonElement || element.tagName === "SUMMARY") return "button";
  if (element instanceof HTMLAnchorElement && element.hasAttribute("href")) return "link";
  return null;
}

const EDITED_FIELDS = new WeakSet<EventTarget>();

function fieldFocused(event: FocusEvent): void {
  if (event.target !== null) EDITED_FIELDS.delete(event.target);
}

function fieldEdited(event: Event): void {
  if (event.target !== null) EDITED_FIELDS.add(event.target);
}

function keyFocus(target: EventTarget | null, origin: FocusOrigin): KeyFocus {
  if (!(target instanceof Element) || target.id === LAYOUT_ID) return LAYOUT_FOCUS;
  const inDialog = target.closest(DIALOG) !== null;
  if (isTyping(target)) {
    const singleLine = target instanceof HTMLInputElement;
    return { kind: "text", singleLine, inDialog, edited: EDITED_FIELDS.has(target) };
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
  private released = false;
  private readonly origins = FOCUS_ORIGINS;

  readonly pressStart = (event: PointerEvent): void => {
    this.pressed = event.target instanceof Node ? event.target : null;
    this.released = false;
    const active = document.activeElement;
    if (active !== null && this.pressed !== null && active.contains(this.pressed)) {
      this.origins.set(active, "pointer");
    }
  };

  readonly pressEnd = (): void => {
    this.released = true;
    setTimeout(() => {
      this.pressed = null;
    }, 0);
  };

  readonly keyed = (): void => {
    if (this.released) this.pressed = null;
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

function pressFocus(event: KeyboardEvent, origins: FocusOrigins): KeyFocus {
  const { target } = event;
  const origin = origins.of(target);
  if (target instanceof HTMLSelectElement && (event.ctrlKey || event.metaKey)) {
    return { kind: "control", role: "button", origin, inDialog: target.closest(DIALOG) !== null };
  }
  return keyFocus(target, origin);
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
    focus: pressFocus(event, origins),
  };
}

export function focusLayout(): void {
  document.getElementById(LAYOUT_ID)?.focus({ preventScroll: true });
}

const POINTER_EVENTS = [
  "pointerdown",
  "pointermove",
  "pointerup",
  "pointercancel",
  "mousedown",
  "mousemove",
  "mouseup",
  "click",
  "dblclick",
  "wheel",
] as const;

const LOCKED_CONTROL = ":disabled, [aria-disabled='true']";

function nextPaint(): Promise<void> {
  return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
}

function replayed(event: Event): Event {
  if (event instanceof WheelEvent) {
    return new WheelEvent(event.type, {
      bubbles: event.bubbles,
      cancelable: event.cancelable,
      composed: event.composed,
      clientX: event.clientX,
      clientY: event.clientY,
      deltaX: event.deltaX,
      deltaY: event.deltaY,
      deltaZ: event.deltaZ,
      deltaMode: event.deltaMode,
      shiftKey: event.shiftKey,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      altKey: event.altKey,
    });
  }
  if (event instanceof DragEvent) {
    return new DragEvent(event.type, {
      bubbles: event.bubbles,
      cancelable: event.cancelable,
      composed: event.composed,
      dataTransfer: keptTransfer(event.dataTransfer),
      clientX: event.clientX,
      clientY: event.clientY,
    });
  }
  if (event instanceof PointerEvent) {
    return new PointerEvent(event.type, {
      bubbles: event.bubbles,
      cancelable: event.cancelable,
      composed: event.composed,
      clientX: event.clientX,
      clientY: event.clientY,
      screenX: event.screenX,
      screenY: event.screenY,
      button: event.button,
      buttons: event.buttons,
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      isPrimary: event.isPrimary,
      pressure: event.pressure,
      width: event.width,
      height: event.height,
      shiftKey: event.shiftKey,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      altKey: event.altKey,
      detail: event.detail,
    });
  }
  if (event instanceof MouseEvent) {
    return new MouseEvent(event.type, {
      bubbles: event.bubbles,
      cancelable: event.cancelable,
      composed: event.composed,
      clientX: event.clientX,
      clientY: event.clientY,
      screenX: event.screenX,
      screenY: event.screenY,
      button: event.button,
      buttons: event.buttons,
      shiftKey: event.shiftKey,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      altKey: event.altKey,
      detail: event.detail,
    });
  }
  if (event instanceof KeyboardEvent) {
    return new KeyboardEvent(event.type, {
      bubbles: event.bubbles,
      cancelable: event.cancelable,
      composed: event.composed,
      key: event.key,
      code: event.code,
      repeat: event.repeat,
      shiftKey: event.shiftKey,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      altKey: event.altKey,
    });
  }
  return new Event(event.type, { bubbles: event.bubbles, cancelable: event.cancelable });
}

function keptTransfer(transfer: DataTransfer | null): DataTransfer | null {
  if (transfer === null) return null;
  const kept = new DataTransfer();
  for (const file of transfer.files) kept.items.add(file);
  for (const type of transfer.types) {
    if (type !== "Files") kept.setData(type, transfer.getData(type));
  }
  return kept;
}

interface HeldEvent {
  readonly target: EventTarget;
  readonly event: Event;
}

const DRAG_START_PX = 4;

function over(element: Element, x: number, y: number): boolean {
  const box = element.getBoundingClientRect();
  return x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
}

function focusField(control: Element): void {
  if (!(control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement)) return;
  if (control.disabled) return;
  control.focus({ preventScroll: true });
}

class EditHandoff {
  private held: HeldEvent[] | null = null;
  private control: Element | null = null;
  private canvas: Element | null = null;
  private undecided: { readonly x: number; readonly y: number } | null = null;
  private replaying = false;

  constructor(private readonly input: IInputController) {}

  readonly pointer = (event: Event): void => {
    if (this.replaying) return;
    if (this.held !== null) {
      this.hold(event);
      if (this.undecided !== null) this.decide(event);
      return;
    }
    if (event.type !== "pointerdown" || !(event instanceof PointerEvent) || event.button !== 0) {
      return;
    }
    const target = event.target;
    if (!(target instanceof Element) || !this.input.followingOtherTab()) return;
    const layout = target.closest(`#${LAYOUT_ID}`);
    const locked = target.closest(LOCKED_CONTROL);
    const rect = layout?.getBoundingClientRect();
    const onLayout = layout !== null && target === layout;
    const intent = this.input.pressIntent({
      onLayout,
      onLockedControl: locked !== null && locked.closest(".editor") !== null,
      additive: event.shiftKey || event.ctrlKey || event.metaKey,
      ndcX: rect ? ((event.clientX - rect.left) / rect.width) * 2 - 1 : 0,
      ndcY: rect ? 1 - ((event.clientY - rect.top) / rect.height) * 2 : 0,
    });
    switch (intent) {
      case "none":
        return;
      case "now":
        this.control = locked;
        this.canvas = onLayout ? layout : null;
        this.begin(event, true);
        return;
      case "drag":
        this.canvas = layout;
        this.held = [];
        this.undecided = { x: event.clientX, y: event.clientY };
        this.hold(event);
        return;
      default: {
        const unhandled: never = intent;
        throw new Error(`unhandled ${String(unhandled)}`);
      }
    }
  };

  private decide(event: Event): void {
    const start = this.undecided;
    if (start === null || !(event instanceof PointerEvent)) return;
    if (event.type === "pointermove") {
      if (Math.hypot(event.clientX - start.x, event.clientY - start.y) < DRAG_START_PX) return;
      this.undecided = null;
      this.take(true);
      return;
    }
    if (event.type === "pointerup") {
      this.undecided = null;
      queueMicrotask(() => this.release());
      return;
    }
    if (event.type === "pointercancel") {
      this.undecided = null;
      this.release();
    }
  }

  private release(): void {
    const held = this.held ?? [];
    this.held = null;
    this.canvas = null;
    this.deliver(held);
  }

  readonly key = (event: KeyboardEvent, press: KeyPress): boolean => {
    if (this.replaying) return false;
    if (this.undecided !== null) return false;
    if (this.held !== null) {
      this.hold(event);
      return true;
    }
    if (event.type !== "keydown" || !this.input.keyWantsEditing(press)) return false;
    this.begin(event, false);
    return true;
  };

  readonly transfer = (event: Event): void => {
    if (this.replaying) return;
    if (this.held !== null) {
      this.hold(event);
      return;
    }
    if (!this.input.followingOtherTab() || !(event instanceof DragEvent)) return;
    if (!(event.target instanceof Element) || event.target.id !== LAYOUT_ID) return;
    if (!carriesFiles(event) && !carriesPaletteItem(event)) return;
    this.begin(event, false);
  };

  private hold(event: Event): void {
    event.stopImmediatePropagation();
    if (event.cancelable) event.preventDefault();
    if (event.target !== null) this.held?.push({ target: event.target, event: replayed(event) });
  }

  private begin(event: Event, pointer: boolean): void {
    this.held = [];
    this.hold(event);
    this.take(pointer);
  }

  private deliver(held: ReadonlyArray<HeldEvent>, canvas: Element | null = null): void {
    this.replaying = true;
    try {
      for (const each of held) {
        const target =
          canvas !== null &&
          (each.event instanceof PointerEvent || each.event instanceof WheelEvent)
            ? canvas
            : each.target;
        try {
          target.dispatchEvent(each.event);
        } catch {
          continue;
        }
      }
    } finally {
      this.replaying = false;
    }
  }

  private take(pointer: boolean): void {
    void this.input.takeEditing().then(async (taken) => {
      await nextPaint();
      const held = this.held ?? [];
      const control = this.control;
      const canvas = this.canvas;
      this.held = null;
      this.control = null;
      this.canvas = null;
      if (!taken) return;
      if (control !== null && control.matches(LOCKED_CONTROL)) {
        this.input.giveBackEditing();
        return;
      }
      this.deliver(held, canvas);
      if (!pointer || control === null) return;
      focusField(control);
      if (held.some((each) => each.event.type === "click")) return;
      const up = held.find((each) => each.event.type === "pointerup");
      if (!up || !(up.event instanceof PointerEvent)) return;
      if (!over(control, up.event.clientX, up.event.clientY)) return;
      control.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          cancelable: true,
          composed: true,
          clientX: up.event.clientX,
          clientY: up.event.clientY,
          button: 0,
          detail: 1,
        }),
      );
    });
  }
}

export function keepFocusNear(pressed: HTMLElement, within: string): void {
  if (focusedByPointer(pressed)) return;
  const homes: HTMLElement[] = [];
  for (let home = pressed.parentElement; home !== null; home = home.parentElement) {
    if (!home.classList.contains("inspector-section-body")) homes.push(home);
    if (home.matches(within)) break;
  }
  setTimeout(() => {
    if (document.activeElement !== document.body) return;
    const stop = homes.flatMap((home) => (home.isConnected ? tabStops(home) : []))[0];
    if (stop === undefined) focusLayout();
    else stop.focus();
  }, 0);
}

function returnToLayoutAfter(field: EventTarget | null): void {
  setTimeout(() => {
    if (document.activeElement === field) focusLayout();
  }, 0);
}

const ENTER_KEY = "Enter";
const SPACE_KEY = " ";
const ESCAPE_KEY = "Escape";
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

let cancelFieldRestore: (() => void) | null = null;

function commitFocusedField(): void {
  cancelFieldRestore?.();
  const field = document.activeElement;
  if (
    (!(field instanceof HTMLInputElement) && !(field instanceof HTMLTextAreaElement)) ||
    !isTyping(field)
  )
    return;
  let start = field.selectionStart;
  let end = field.selectionEnd;
  let direction = field.selectionDirection;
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
  const stop = (): void => {
    observer.disconnect();
    document.removeEventListener("focusin", moved, true);
    document.removeEventListener("pointerdown", stop, true);
    document.removeEventListener("select", rememberSelection, true);
    field.removeEventListener("keyup", rememberSelection);
    field.removeEventListener("keydown", left);
    if (cancelFieldRestore === stop) cancelFieldRestore = null;
  };
  const rememberSelection = (): void => {
    if (field.isConnected && document.activeElement === field) {
      start = field.selectionStart;
      end = field.selectionEnd;
      direction = field.selectionDirection;
    }
  };
  const moved = (event: FocusEvent): void => {
    if (event.target !== field) stop();
  };
  const left = (event: Event): void => {
    if (!(event instanceof KeyboardEvent)) return;
    const submits = event.key === ENTER_KEY && field instanceof HTMLInputElement;
    if (submits || event.key === "Escape") stop();
  };
  const restoreReplacement = (): void => {
    if (field.isConnected) return;
    if (document.activeElement !== document.body) {
      stop();
      return;
    }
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
      stop();
      restore(replacement);
    } else if (replacement instanceof HTMLButtonElement) {
      stop();
      replacement.focus({ preventScroll: true });
    }
  };
  const observer = new MutationObserver(restoreReplacement);
  observer.observe(document.body, { childList: true, subtree: true });
  document.addEventListener("focusin", moved, true);
  document.addEventListener("pointerdown", stop, true);
  document.addEventListener("select", rememberSelection, true);
  field.addEventListener("keyup", rememberSelection);
  field.addEventListener("keydown", left);
  cancelFieldRestore = stop;
  restoreReplacement();
}

export function useEditorInput(input: IInputController, shell: InputShell): void {
  useEffect(() => {
    input.setShell({ ...shell, commitFocusedField });
    return () => input.setShell(null);
  }, [input, shell]);
  useEffect(() => {
    const origins = new FocusOrigins();
    const handoff = new EditHandoff(input);
    const onHandoffKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) return;
      handoff.key(event, keyPress(event, origins));
    };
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
      if (event.key === ESCAPE_KEY && document.querySelector(":popover-open") !== null) return;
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
    const held = { capture: true, passive: false } as const;
    for (const type of POINTER_EVENTS) window.addEventListener(type, handoff.pointer, held);
    window.addEventListener("keydown", onHandoffKey, held);
    window.addEventListener("keyup", onHandoffKey, held);
    window.addEventListener("drop", handoff.transfer, held);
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
    document.addEventListener("focusin", fieldFocused, true);
    document.addEventListener("input", fieldEdited, true);
    window.addEventListener("keydown", origins.keyed, true);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("pointermove", onPointer, { passive: true });
    window.addEventListener("pointerdown", onPointer, { passive: true });
    window.addEventListener("blur", onBlur);
    return () => {
      for (const type of POINTER_EVENTS) window.removeEventListener(type, handoff.pointer, held);
      window.removeEventListener("keydown", onHandoffKey, held);
      window.removeEventListener("keyup", onHandoffKey, held);
      window.removeEventListener("drop", handoff.transfer, held);
      document.removeEventListener("pointerdown", origins.pressStart, true);
      document.removeEventListener("pointerup", origins.pressEnd, true);
      document.removeEventListener("pointercancel", origins.pressEnd, true);
      document.removeEventListener("focusin", origins.focused, true);
      document.removeEventListener("focusin", fieldFocused, true);
      document.removeEventListener("input", fieldEdited, true);
      window.removeEventListener("keydown", origins.keyed, true);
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
