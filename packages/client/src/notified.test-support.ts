export function expectWhenNotified(
  source: { subscribe(listener: () => void): () => void },
  assertion: () => unknown,
): Promise<void> {
  return new Promise<void>((resolve) => {
    let finished = false;
    let unsubscribe: (() => void) | undefined;
    const check = (): void => {
      if (finished) return;
      try {
        assertion();
      } catch {
        return;
      }
      finished = true;
      unsubscribe?.();
      resolve();
    };
    let scheduled = false;
    unsubscribe = source.subscribe(() => {
      if (finished || scheduled) return;
      scheduled = true;
      queueMicrotask(() => {
        scheduled = false;
        check();
      });
    });
    if (finished) unsubscribe();
    else check();
  });
}
