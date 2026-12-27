export type FocusOrigin = "pointer" | "keyboard";

export type ControlRole =
  | "button"
  | "link"
  | "toggle"
  | "radio"
  | "radio-button"
  | "slider"
  | "tab";

export type KeyFocus =
  | { readonly kind: "layout" }
  | {
      readonly kind: "text";
      readonly singleLine: boolean;
      readonly inDialog: boolean;
      readonly edited: boolean;
    }
  | {
      readonly kind: "control";
      readonly role: ControlRole;
      readonly origin: FocusOrigin;
      readonly inDialog: boolean;
    };

export const LAYOUT_FOCUS: KeyFocus = { kind: "layout" };

const SPACE = " ";
const ENTER = "Enter";
export const ARROWS: ReadonlySet<string> = new Set([
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
]);
export const RANGE_KEYS: ReadonlySet<string> = new Set([
  ...ARROWS,
  "Home",
  "End",
  "PageUp",
  "PageDown",
]);
const TAB_LIST_KEYS: ReadonlySet<string> = new Set([...ARROWS, "Home", "End", SPACE, ENTER]);

export function controlOwnsKey(role: ControlRole, key: string): boolean {
  switch (role) {
    case "button":
      return key === SPACE || key === ENTER;
    case "link":
      return key === ENTER;
    case "toggle":
      return key === SPACE;
    case "radio":
      return key === SPACE || ARROWS.has(key);
    case "radio-button":
      return key === SPACE || key === ENTER || ARROWS.has(key);
    case "slider":
      return RANGE_KEYS.has(key);
    case "tab":
      return TAB_LIST_KEYS.has(key);
    default: {
      const unhandled: never = role;
      throw new Error(`unhandled control role ${String(unhandled)}`);
    }
  }
}
