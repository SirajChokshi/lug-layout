import { Container } from "inversify";
import { describe, expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { SHEET_TYPEFACE } from "../tokens.ts";
import { DrawBounds, type Lattice } from "./draw-bounds.ts";
import { group, IDENTITY, rgb, type Box, type DrawItem, type Paint } from "./draw-list.ts";
import { textStyle } from "./sheet-paints.ts";

const container = new Container();
container.load(
  ...mainThreadModules({
    bundleBaseUrl: "unused",
    disclaimer: "unused",
    startSimWorker: () => new MessageChannel().port1,
  }),
);
const bounds = new DrawBounds(container.get(SHEET_TYPEFACE));

const INK: Paint = {
  fill: null,
  fillOpacity: 1,
  stroke: rgb("#112233"),
  strokeMm: 0.5,
  dashMm: [],
};

function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

const SPREAD_MM = 900;
const KINDS = 6;

function drawing(random: () => number, count: number, depth: number): DrawItem[] {
  const at = (): number => (random() - 0.25) * SPREAD_MM;
  const span = (): number => (random() < 0.2 ? random() * SPREAD_MM : random() * 30);
  const items: DrawItem[] = [];
  for (let i = 0; i < count; i++) {
    const x = at();
    const y = at();
    const kind = Math.floor(random() * KINDS);
    if (kind === 0) {
      items.push({
        kind: "rect",
        role: "rect",
        paint: INK,
        box: { x, y, width: span(), height: span() },
      });
    } else if (kind === 1) {
      items.push({ kind: "line", role: "line", paint: INK, from: [x, y], to: [at(), y + span()] });
    } else if (kind === 2) {
      items.push({
        kind: "circle",
        role: "circle",
        paint: INK,
        center: [x, y],
        radius: span() / 2,
      });
    } else if (kind === 3) {
      items.push({
        kind: "path",
        role: "path",
        paint: INK,
        closed: true,
        rings: [
          [
            [x, y],
            [x + span(), y],
            [x, y + span()],
          ],
        ],
      });
    } else if (kind === 4) {
      items.push({
        kind: "text",
        role: "text",
        style: textStyle(3, { halo: random() < 0.5, anchor: "middle" }),
        at: [x, y],
        text: "A".repeat(1 + Math.floor(random() * 12)),
        turn: random() < 0.5 ? "none" : "counterclockwise",
      });
    } else if (depth > 0) {
      const inner = group(
        "group",
        drawing(random, Math.floor(random() * 6), depth - 1),
        { scale: 0.5 + random(), dx: at() / 4, dy: at() / 4 },
        random() < 0.5 ? null : { x, y, width: span(), height: span() },
      );
      items.push(inner);
      if (random() < 0.3) items.push(inner);
    }
  }
  return items;
}

function windowsOver({ covered, columns, rows }: Lattice, random: () => number): Box[] {
  const width = covered.width / Math.max(1, columns) + 10;
  const height = covered.height / Math.max(1, rows) + 10;
  const windows: Box[] = [];
  for (let row = 0; row < Math.max(1, rows); row++) {
    for (let column = 0; column < Math.max(1, columns); column++) {
      windows.push({
        x: covered.x + column * (width - 10),
        y: covered.y + row * (height - 10),
        width,
        height,
      });
    }
  }
  for (let i = 0; i < 12; i++) {
    windows.push({
      x: (random() - 0.5) * 2 * SPREAD_MM,
      y: (random() - 0.5) * 2 * SPREAD_MM,
      width: random() < 0.2 ? 0 : random() * SPREAD_MM,
      height: random() < 0.2 ? 0 : random() * SPREAD_MM,
    });
  }
  return windows;
}

const LATTICES: ReadonlyArray<Lattice> = [
  { covered: { x: 0, y: 0, width: 600, height: 420 }, columns: 3, rows: 2 },
  { covered: { x: -100, y: 50, width: 297, height: 210 }, columns: 1, rows: 1 },
  { covered: { x: 20, y: -30, width: 550, height: 610 }, columns: 11, rows: 13 },
  { covered: { x: 0, y: 0, width: 0, height: 0 }, columns: 4, rows: 4 },
  { covered: { x: 0, y: 0, width: 600, height: 420 }, columns: 0, rows: 0 },
];

describe("DrawBounds", () => {
  it("keeps through an index, for any window, the items, groups and order that culling the whole drawing by that window keeps", () => {
    let kept = 0;
    let dropped = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const random = seeded(seed);
      const items = drawing(random, 60, 3);
      for (const lattice of LATTICES) {
        const index = bounds.index(items, lattice);
        for (const window of windowsOver(lattice, random)) {
          const whole = bounds.culled(items, IDENTITY, window);
          expect(index.culled(window)).toEqual(whole);
          kept += whole.length;
          dropped += items.length - whole.length;
        }
      }
    }
    expect(kept).toBeGreaterThan(1000);
    expect(dropped).toBeGreaterThan(1000);
  });
});
