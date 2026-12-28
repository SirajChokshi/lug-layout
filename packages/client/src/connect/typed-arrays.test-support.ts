export const TYPED_ARRAYS = [
  "Float64Array",
  "Float32Array",
  "Int32Array",
  "Uint32Array",
  "Int16Array",
  "Uint16Array",
  "Int8Array",
  "Uint8Array",
] as const;

export async function constructedDuring(
  names: ReadonlyArray<string>,
  run: () => void | Promise<void>,
): Promise<number> {
  const global = globalThis as unknown as Record<string, new (...args: never[]) => unknown>;
  const originals = names.map((name) => global[name]);
  let constructed = 0;
  names.forEach((name, i) => {
    const Original = originals[i];
    if (!Original) return;
    global[name] = class extends (Original as new (...args: unknown[]) => object) {
      static override [Symbol.hasInstance](value: unknown): boolean {
        return value instanceof Original;
      }

      constructor(...args: unknown[]) {
        super(...args);
        constructed++;
      }
    } as unknown as new (...args: never[]) => unknown;
  });
  try {
    const running = run();
    if (running) await running;
  } finally {
    names.forEach((name, i) => {
      const Original = originals[i];
      if (Original) global[name] = Original;
    });
  }
  return constructed;
}

export function typedArraysConstructedDuring(run: () => void | Promise<void>): Promise<number> {
  return constructedDuring(TYPED_ARRAYS, run);
}
