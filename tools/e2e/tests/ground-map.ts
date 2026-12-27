import type { Page } from "@playwright/test";

export interface GroundSample {
  readonly sx: number;
  readonly sy: number;
  readonly x: number;
  readonly z: number;
}

export interface GroundMap {
  screenOf(x: number, z: number): { readonly sx: number; readonly sy: number };
}

const UNKNOWNS = 8;
const MIN_SAMPLES = 4;

interface Normalizer {
  readonly offsetA: number;
  readonly offsetB: number;
  readonly scale: number;
}

function normalizer(values: ReadonlyArray<readonly [number, number]>): Normalizer {
  const meanA = values.reduce((sum, [a]) => sum + a, 0) / values.length;
  const meanB = values.reduce((sum, [, b]) => sum + b, 0) / values.length;
  const spread =
    values.reduce((sum, [a, b]) => sum + Math.hypot(a - meanA, b - meanB), 0) / values.length;
  return { offsetA: meanA, offsetB: meanB, scale: spread > 0 ? 1 / spread : 1 };
}

function solve(matrix: number[][], rhs: number[]): number[] {
  const n = rhs.length;
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(matrix[row]?.[col] ?? 0) > Math.abs(matrix[pivot]?.[col] ?? 0)) pivot = row;
    }
    const pivotRow = matrix[pivot];
    const colRow = matrix[col];
    if (!pivotRow || !colRow || Math.abs(pivotRow[col] ?? 0) < 1e-12) {
      throw new Error("the ground samples do not determine a projection");
    }
    matrix[pivot] = colRow;
    matrix[col] = pivotRow;
    [rhs[pivot], rhs[col]] = [rhs[col] ?? 0, rhs[pivot] ?? 0];
    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const target = matrix[row];
      if (!target) continue;
      const factor = (target[col] ?? 0) / (pivotRow[col] ?? 1);
      for (let k = col; k < n; k++) target[k] = (target[k] ?? 0) - factor * (pivotRow[k] ?? 0);
      rhs[row] = (rhs[row] ?? 0) - factor * (rhs[col] ?? 0);
    }
  }
  return rhs.map((value, i) => value / (matrix[i]?.[i] ?? 1));
}

export function fitGroundMap(samples: ReadonlyArray<GroundSample>): GroundMap {
  if (samples.length < MIN_SAMPLES) throw new Error("too few ground samples for a projection");
  const world = normalizer(samples.map((s) => [s.x, s.z]));
  const screen = normalizer(samples.map((s) => [s.sx, s.sy]));
  const normal = Array.from({ length: UNKNOWNS }, () => Array.from({ length: UNKNOWNS }, () => 0));
  const rhs = Array.from({ length: UNKNOWNS }, () => 0);
  const accumulate = (row: ReadonlyArray<number>, value: number): void => {
    for (let i = 0; i < UNKNOWNS; i++) {
      const line = normal[i];
      if (!line) continue;
      for (let j = 0; j < UNKNOWNS; j++) line[j] = (line[j] ?? 0) + (row[i] ?? 0) * (row[j] ?? 0);
      rhs[i] = (rhs[i] ?? 0) + (row[i] ?? 0) * value;
    }
  };
  for (const sample of samples) {
    const x = (sample.x - world.offsetA) * world.scale;
    const z = (sample.z - world.offsetB) * world.scale;
    const u = (sample.sx - screen.offsetA) * screen.scale;
    const v = (sample.sy - screen.offsetB) * screen.scale;
    accumulate([x, z, 1, 0, 0, 0, -x * u, -z * u], u);
    accumulate([0, 0, 0, x, z, 1, -x * v, -z * v], v);
  }
  const [h1 = 0, h2 = 0, h3 = 0, h4 = 0, h5 = 0, h6 = 0, h7 = 0, h8 = 0] = solve(normal, rhs);
  return {
    screenOf(xLdu, zLdu) {
      const x = (xLdu - world.offsetA) * world.scale;
      const z = (zLdu - world.offsetB) * world.scale;
      const w = h7 * x + h8 * z + 1;
      return {
        sx: (h1 * x + h2 * z + h3) / w / screen.scale + screen.offsetA,
        sy: (h4 * x + h5 * z + h6) / w / screen.scale + screen.offsetB,
      };
    },
  };
}

interface PointerInputState {
  altKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  buttons: number;
  pointerId: number;
}

interface SamplingDocument extends Document {
  groundPointerInput?: PointerInputState;
}

export function trackGroundPointerInput(): void {
  const current: SamplingDocument = document;
  if (current.groundPointerInput) return;
  const state: PointerInputState = {
    altKey: false,
    ctrlKey: false,
    shiftKey: false,
    metaKey: false,
    buttons: 0,
    pointerId: 1,
  };
  current.groundPointerInput = state;
  const record = (event: Event): void => {
    if (!event.isTrusted) return;
    if (event instanceof KeyboardEvent || event instanceof MouseEvent) {
      state.altKey = event.altKey;
      state.ctrlKey = event.ctrlKey;
      state.shiftKey = event.shiftKey;
      state.metaKey = event.metaKey;
    }
    if (event instanceof PointerEvent && event.pointerType === "mouse") {
      state.buttons = event.buttons;
      state.pointerId = event.pointerId;
    }
  };
  for (const type of ["keydown", "keyup", "pointerdown", "pointerup", "pointermove"]) {
    window.addEventListener(type, record, { capture: true, passive: true });
  }
}

export async function sampleGround(
  page: Page,
  points: ReadonlyArray<{ readonly sx: number; readonly sy: number }>,
): Promise<ReadonlyArray<GroundSample>> {
  const result = await page.evaluate(
    async (candidates) => {
      const current: SamplingDocument = document;
      const input = current.groundPointerInput;
      if (!input) throw new Error("the ground sampling input tracker is missing");
      const root = document.querySelector(".editor");
      const samples: GroundSample[] = [];
      let last: { sx: number; sy: number } | null = null;
      for (const { sx, sy } of candidates) {
        const element = document.elementFromPoint(sx, sy);
        if (!element?.matches("canvas.scene")) continue;
        element.dispatchEvent(
          new PointerEvent("pointermove", {
            bubbles: true,
            composed: true,
            clientX: sx,
            clientY: sy,
            screenX: sx,
            screenY: sy,
            pointerType: "mouse",
            isPrimary: true,
            button: -1,
            ...input,
          }),
        );
        last = { sx, sy };
        if (root?.getAttribute("data-layout-worker") === "waiting") {
          await new Promise<void>((resolve, reject) => {
            const observer = new MutationObserver(() => {
              if (root.getAttribute("data-layout-worker") !== "waiting") {
                observer.disconnect();
                window.clearTimeout(timer);
                resolve();
              }
            });
            const timer = window.setTimeout(() => {
              observer.disconnect();
              reject(new Error("the layout worker did not finish sampling the ground"));
            }, 60_000);
            observer.observe(root, { attributes: true, attributeFilter: ["data-layout-worker"] });
          });
        }
        const value = root?.getAttribute("data-hover");
        if (!value) continue;
        const [x, z] = value.split(",").map(Number);
        if (x === undefined || z === undefined) {
          throw new Error(`unreadable hover "${value}"`);
        }
        samples.push({ sx, sy, x, z });
      }
      return { samples, last };
    },
    [...points],
  );
  if (result.last) await page.mouse.move(result.last.sx, result.last.sy);
  return result.samples;
}
