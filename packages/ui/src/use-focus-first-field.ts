import { useEffect, type RefObject } from "react";

export function useFocusFirstField(form: RefObject<HTMLElement | null>, opened: boolean): void {
  useEffect(() => {
    if (opened) form.current?.querySelector<HTMLInputElement>("input")?.focus();
  }, [form, opened]);
}
