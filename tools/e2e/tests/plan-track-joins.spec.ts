import { expect, test, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { POSE16_IDENTITY } from "@brr/math";
import { laidFrom, ldrawLine, userFileHeader, type TrackStep } from "./catalog-track-file.ts";
import {
  EditorPage,
  STUD,
  TRACK_ITEM,
  type LatticePoint,
  type ScreenPoint,
  type TrackEnd,
} from "./editor-page.ts";

const MODEL_FILE = "my-bend.ldr";
const STRAIGHT = "ldraw:74746";
const CURVE = "ldraw:74747";
const BEND: ReadonlyArray<TrackStep> = [
  [STRAIGHT, 0, 1],
  [CURVE, 0, 1],
  [CURVE, 0, 1],
  [STRAIGHT, 0, 1],
];
const PLACED_AT: LatticePoint = { x: -320, z: 0 };
const DRAWN_FROM: LatticePoint = { x: -480, z: 720 };
const DRAWN_TO: LatticePoint = { x: 320, z: 720 };
const ZOOM_OUT = 300;
const SAMPLE_REACH_PX = 3;
const GREEN_MIN = 140;
const GREEN_LEAD = 50;
const LEAST_JOIN_PX = 2;
const ACROSS_LDU = [-STUD, STUD];
const HEADING_RADIANS = (2 * Math.PI) / 16;
const STRAIGHT_JOIN_LDU = 16 * STUD;
const OVERLAY_HIDDEN =
  ".scene-labels, .placement-chip, .tool-hud, .hotbar-dock { display: none !important; }";

interface Join {
  readonly at: TrackEnd;
}

function bend(): string {
  return [
    ...userFileHeader(MODEL_FILE),
    ...laidFrom(POSE16_IDENTITY, BEND).map(ldrawLine),
    "",
  ].join("\n");
}

function samePoint(a: TrackEnd, b: TrackEnd): boolean {
  return a.xLdu === b.xLdu && a.zLdu === b.zLdu;
}

async function joinsOf(editor: EditorPage): Promise<ReadonlyArray<Join>> {
  const ends = (await editor.trackRoutes()).flatMap((route) => [route.from, route.to]);
  const open = await editor.trackEnds();
  return ends
    .filter(
      (end, index) =>
        ends.findIndex((other) => samePoint(other, end)) === index &&
        !open.some((free) => samePoint(free, end)),
    )
    .map((at) => ({ at }));
}

async function greenNear(page: Page, points: ReadonlyArray<ScreenPoint>): Promise<number[]> {
  const style = await page.addStyleTag({ content: OVERLAY_HIDDEN });
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
  const shot = await page.screenshot();
  await style.evaluate((node) => node.parentNode?.removeChild(node));
  const viewport = page.viewportSize();
  return page.evaluate(
    async ({ bytes, samples, cssWidth, reach, greenMin, greenLead }) => {
      const bitmap = await createImageBitmap(
        new Blob([new Uint8Array(bytes)], { type: "image/png" }),
      );
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext("2d");
      if (!context) throw new Error("no 2D canvas to read the screenshot back");
      context.drawImage(bitmap, 0, 0);
      const { data, width, height } = context.getImageData(0, 0, bitmap.width, bitmap.height);
      const scale = width / cssWidth;
      return samples.map(({ sx, sy }) => {
        const cx = Math.round(sx * scale);
        const cy = Math.round(sy * scale);
        let green = 0;
        for (let y = Math.max(0, cy - reach); y <= Math.min(height - 1, cy + reach); y++) {
          for (let x = Math.max(0, cx - reach); x <= Math.min(width - 1, cx + reach); x++) {
            const o = (y * width + x) * 4;
            const r = data[o] ?? 0;
            const g = data[o + 1] ?? 0;
            const b = data[o + 2] ?? 0;
            if (g >= greenMin && g - Math.max(r, b) >= greenLead) green++;
          }
        }
        return green;
      });
    },
    {
      bytes: [...shot],
      samples: points,
      cssWidth: viewport?.width ?? 1600,
      reach: SAMPLE_REACH_PX,
      greenMin: GREEN_MIN,
      greenLead: GREEN_LEAD,
    },
  );
}

async function marksAt(page: Page, editor: EditorPage, ends: ReadonlyArray<TrackEnd>) {
  const across = ends.flatMap((end) => {
    const heading = end.heading * HEADING_RADIANS;
    return ACROSS_LDU.map((offset) =>
      editor.screenOfPoint(
        end.xLdu - Math.sin(heading) * offset,
        0,
        end.zLdu + Math.cos(heading) * offset,
      ),
    );
  });
  const green = await greenNear(page, await Promise.all(across));
  return ends.map((_, index) => {
    const marked = green
      .slice(index * ACROSS_LDU.length, (index + 1) * ACROSS_LDU.length)
      .map((count) => count >= LEAST_JOIN_PX);
    return marked.every(Boolean) ? "marked" : marked.some(Boolean) ? "partly" : "bare";
  });
}

test("in the 2D plan every join of a user's own curving track file and of track drawn beside it is marked across the track, its open ends are not, and 3D draws no join marks", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const file = test.info().outputPath(MODEL_FILE);
  await writeFile(file, bend());
  const model = await editor.importModel(file);
  expect(model.status, model.text).toBe("placeable");
  await editor.placeAt(model.item, PLACED_AT);
  await editor.escape();
  await editor.chooseMode("plan");
  await editor.zoom(ZOOM_OUT);
  await editor.choose(TRACK_ITEM);
  const drawn = await editor.dragTrack(DRAWN_FROM, DRAWN_TO);
  expect(drawn.lastCommit).toBe("laid");
  await editor.escape();

  const routes = await editor.trackRoutes();
  const joins = await joinsOf(editor);
  const open = await editor.trackEnds();
  const inside = routes
    .filter(
      (route) =>
        route.from.heading % 4 === 0 &&
        Math.hypot(route.to.xLdu - route.from.xLdu, route.to.zLdu - route.from.zLdu) ===
          STRAIGHT_JOIN_LDU,
    )
    .map((route) => ({
      xLdu: (route.from.xLdu + route.to.xLdu) / 2,
      zLdu: (route.from.zLdu + route.to.zLdu) / 2,
      heading: route.from.heading,
    }));
  const joinEnds = joins.map((join) => join.at);
  const inPlan = {
    joins: await marksAt(page, editor, joinEnds),
    open: await marksAt(page, editor, open),
    inside: await marksAt(page, editor, inside),
  };
  await page.locator('.view-controls [data-action="view-orbit"]').click();
  await expect(page.locator(".view-controls")).not.toHaveAttribute("data-view", "plan");
  const in3d = await marksAt(page, editor, joinEnds);

  expect(joins).toHaveLength(BEND.length - 1 + drawn.pieces - 1);
  expect(new Set(joinEnds.map((end) => end.heading % 4)).size).toBeGreaterThan(1);
  expect(open).toHaveLength(4);
  expect(inside.length).toBeGreaterThan(0);
  expect({ inPlan, in3d }).toEqual({
    inPlan: {
      joins: joinEnds.map(() => "marked"),
      open: open.map(() => "bare"),
      inside: inside.map(() => "bare"),
    },
    in3d: joinEnds.map(() => "bare"),
  });
});
