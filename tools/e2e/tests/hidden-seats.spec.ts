import { expect, test, type Page } from "@playwright/test";
import { EditorPage, type LatticePoint, type ScreenPoint } from "./editor-page.ts";
import { libraryPart } from "./library-part.ts";

const BASEPLATE = "ldraw:3811@2";
const HIPS_AND_LEGS = libraryPart("73200bp05");
const TORSO_WITH_ARMS = libraryPart("76382puh");
const RED = 4;
const BLUE = 1;
const LEGS_AT: LatticePoint = { x: 0, z: 0 };
const STUD_UNDER_THE_LEGS = { x: 10, y: 0, z: -10 };
const HIPS_TOP_LDU = 40;
const HIPS_TOP_PLATES = 5;
const OVERVIEW_ZOOM = 120;
const ZOOM_IN_STEP = -120;
const CLOSE_ZOOM_STEPS = 4;
const TILTS_TOWARD_TOP_DOWN = 4;
const TILT_STEP_PX = 52;
const SEAT_TIMEOUT_MS = 30_000;
const HIP_SEAT = { x: LEGS_AT.x, z: LEGS_AT.z, yPlates: HIPS_TOP_PLATES - 1, rot: 0 };

interface Camera {
  readonly name: string;
  readonly tilts: number;
  readonly aim: (editor: EditorPage) => Promise<ScreenPoint>;
}

const CAMERAS: ReadonlyArray<Camera> = [
  {
    name: "straight down and close, the cursor on a baseplate stud under the legs",
    tilts: TILTS_TOWARD_TOP_DOWN,
    aim: (editor) =>
      editor.screenOfPoint(STUD_UNDER_THE_LEGS.x, STUD_UNDER_THE_LEGS.y, STUD_UNDER_THE_LEGS.z),
  },
  {
    name: "at the default slant and close, the cursor on the top of the hips",
    tilts: 0,
    aim: (editor) => editor.screenOfPoint(LEGS_AT.x, HIPS_TOP_LDU, LEGS_AT.z),
  },
];

async function tiltTowardTopDown(page: Page, tilts: number): Promise<void> {
  if (tilts === 0) return;
  const box = await page.locator("canvas.scene").boundingBox();
  if (!box) throw new Error("the scene canvas has no box to drag the view from");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down({ button: "right" });
  await page.mouse.move(x, y + tilts * TILT_STEP_PX, { steps: tilts });
  await page.mouse.up({ button: "right" });
}

async function heldSeat(editor: EditorPage, page: Page, point: ScreenPoint) {
  await page.mouse.move(point.sx, point.sy);
  const { placement } = await editor.hoverIn("assist");
  return {
    pose: placement?.pose ?? null,
    matesTheBaseplate:
      placement?.mates.some((mate) =>
        mate.partners.some((partner) => partner.item === BASEPLATE),
      ) ?? false,
  };
}

for (const camera of CAMERAS) {
  test(`a library torso held over library hips and legs on a baseplate takes the hip pegs, never baseplate studs hidden under the legs: ${camera.name}`, async ({
    page,
  }) => {
    const editor = await EditorPage.open(page);
    await editor.serveLdrawLibrary();
    await editor.zoom(OVERVIEW_ZOOM);
    await tiltTowardTopDown(page, camera.tilts);
    await editor.placeAt(BASEPLATE, LEGS_AT);
    await editor.escape();
    await editor.searchPalette(HIPS_AND_LEGS.number);
    const legs = await editor.pickLibraryPart(HIPS_AND_LEGS, RED);
    expect(legs.status, legs.text).toBe("placeable");
    await editor.clickAt(LEGS_AT);
    await editor.escape();
    for (let step = 0; step < CLOSE_ZOOM_STEPS; step++) await editor.zoomAt(LEGS_AT, ZOOM_IN_STEP);
    await editor.searchPalette(TORSO_WITH_ARMS.number);
    const torso = await editor.pickLibraryPart(TORSO_WITH_ARMS, BLUE);
    expect(torso.status, torso.text).toBe("placeable");
    const point = await camera.aim(editor);

    await expect
      .poll(() => heldSeat(editor, page, point), { timeout: SEAT_TIMEOUT_MS })
      .toEqual({ pose: HIP_SEAT, matesTheBaseplate: false });
  });
}
