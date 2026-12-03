import { useEffect, useState } from "react";

export function useSettledText(text: string, holdMs: number, scope: string): string {
  const [settled, setSettled] = useState(text);
  const [settledScope, setSettledScope] = useState(scope);
  if (scope !== settledScope) {
    setSettledScope(scope);
    setSettled(text);
  }
  useEffect(() => {
    if (text === settled) return undefined;
    const timer = window.setTimeout(() => setSettled(text), holdMs);
    return () => window.clearTimeout(timer);
  }, [text, settled, holdMs]);
  return settled;
}
