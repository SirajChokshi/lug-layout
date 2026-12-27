import { useRef, useState, type ChangeEvent, type FocusEvent, type KeyboardEvent } from "react";

export function useDraftText(value: string, commit: (draft: string, eventTimeMs: number) => void) {
  const [draft, setDraft] = useState<string | null>(null);
  const cancelled = useRef(false);
  return {
    value: draft ?? value,
    onChange: (event: ChangeEvent<HTMLInputElement>): void => setDraft(event.currentTarget.value),
    onBlur: (event: FocusEvent<HTMLInputElement>): void => {
      if (!cancelled.current && draft !== null && draft !== value) commit(draft, event.timeStamp);
      cancelled.current = false;
      setDraft(null);
    },
    onKeyDown: (event: KeyboardEvent<HTMLInputElement>): void => {
      if (event.key !== "Enter" && event.key !== "Escape") return;
      cancelled.current = event.key === "Escape";
      event.currentTarget.blur();
    },
  };
}
