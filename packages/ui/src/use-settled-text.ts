import { useEffect, useState } from "react";

export function useSettledText(text: string, holdMs: number): string {
  const [settled, setSettled] = useState(text);
  useEffect(() => {
    if (text === settled) return undefined;
    const timer = window.setTimeout(() => setSettled(text), holdMs);
    return () => window.clearTimeout(timer);
  }, [text, settled, holdMs]);
  return settled;
}
