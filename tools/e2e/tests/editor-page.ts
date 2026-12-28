import type { HoverMateCount, PlacementHover, PlacementMode, ShellMode } from "@brr/client";
import type { FetchFunction } from "@brr/import";
import type { GraphicsApi } from "@brr/render";
import {
  expect,
  type BrowserContext,
  type FileChooser,
  type Locator,
  type Page,
} from "@playwright/test";
import { spawnSync } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, rename, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  fitGroundMap,
  sampleGround,
  trackGroundPointerInput,
  type GroundMap,
  type GroundSample,
} from "./ground-map.ts";
import type { LibraryPart } from "./library-part.ts";
import { ServedBake } from "./served-bake.ts";
import { UsersOwnParts } from "./users-own-parts.ts";

export const STUD = 20;
const WORKING_VIEW_DISTANCE_LDU = 2_600;
export const TRACK_ITEM = "track:ldraw:74746";
export const NINE_VOLT_TRACK = "rebrickable-theme:236";
const TRACK_ITEM_PREFIX = "track";
const TRACK_TOOL_BRUSHES: Readonly<Record<string, string>> = {
  "track:ldraw:74746": NINE_VOLT_TRACK,
  "track:ldraw:74746@8": "rebrickable-theme:236@8",
  "track:ldraw:53401": "rebrickable-theme:66",
  "track:ldraw:3240bc01": "rebrickable-theme:234",
  "track:ldraw:3228bc01": "rebrickable-theme:235",
};

const READY_TIMEOUT_MS = 150_000;
const LAYOUT_IDLE_MS = 60_000;
const SAMPLE_GRID = [-2, -1, 0, 1, 2] as const;
const SAMPLE_STEPS_PX = [140, 70] as const;
const MIN_SAMPLE_ROWS = 2;
const MIN_ROW_SAMPLES = 2;
const LOCAL_SAMPLES_PX = [-12, 0, 12] as const;
const SEEK_ATTEMPTS = 4;
const DRAG_STEPS = 10;
const QUARTER_TURNS = 4;
const SETTLED_STATUS = /^(?:ready|error)$/u;
const STUDS_META = /(\d+(?:\.\d+)?) ?× ?(\d+(?:\.\d+)?)/u;
const PIECE_LENGTH_META = /(\d+) studs? long/u;
const MODEL_IMPORT_TIMEOUT_MS = 180_000;
const GITHUB_RAW = "https://raw.githubusercontent.com/**";
const PINNED_LDRAW: ReadonlyArray<URL> = [
  new URL("../../../.cache/ldraw/", import.meta.url),
  new URL("../../../.cache/ldraw-audit/", import.meta.url),
  new URL("../../../.cache/ldraw-library/", import.meta.url),
  new URL("../../../.cache/ldraw-starters/", import.meta.url),
];
const HTTP_NOT_FOUND = 404;
const PLACEABLE = "placeable";

function samplesSpanRows(samples: ReadonlyArray<GroundSample>): boolean {
  const rows = new Map<number, number>();
  for (const { sy } of samples) rows.set(sy, (rows.get(sy) ?? 0) + 1);
  return [...rows.values()].filter((count) => count >= MIN_ROW_SAMPLES).length >= MIN_SAMPLE_ROWS;
}

function pinnedLdrawPath(url: string): string | undefined {
  return LDRAW_PATH.exec(decodeURIComponent(new URL(url).pathname))?.groups?.["path"];
}

const CATALOG = fileURLToPath(new URL("../../../.cache/catalog/ldraw-library/", import.meta.url));
const FULL_LIBRARY = join(CATALOG, "..", "..", "e2e-ldraw-library");
let fullLibrary: Promise<URL> | undefined;

async function extractFullLibrary(): Promise<URL> {
  const present = await access(join(FULL_LIBRARY, "parts")).then(
    () => true,
    () => false,
  );
  if (!present) {
    await mkdir(join(FULL_LIBRARY, ".."), { recursive: true });
    const scratch = await mkdtemp(`${FULL_LIBRARY}-`);
    const unpacked = spawnSync(
      "tar",
      ["-xzf", join(CATALOG, "ldraw-parts.tar.gz"), "-C", scratch, "--strip-components=2"],
      { encoding: "utf8" },
    );
    if (unpacked.status !== 0)
      throw new Error(`the pinned LDraw library didn't unpack: ${unpacked.stderr}`);
    await rename(scratch, FULL_LIBRARY).catch(() => rm(scratch, { recursive: true, force: true }));
  }
  return pathToFileURL(`${FULL_LIBRARY}/`);
}

const pinnedFiles = new Map<string, Promise<Buffer<ArrayBuffer> | null>>();

function pinnedFile(path: string): Promise<Buffer<ArrayBuffer> | null> {
  let file = pinnedFiles.get(path);
  if (!file) {
    file = readPinnedFile(path);
    pinnedFiles.set(path, file);
  }
  return file;
}

async function readPinnedFile(path: string): Promise<Buffer<ArrayBuffer> | null> {
  for (const root of PINNED_LDRAW) {
    const bytes = await readFile(new URL(path, root)).catch(() => null);
    if (bytes !== null) return bytes;
  }
  fullLibrary ??= extractFullLibrary();
  const root = await fullLibrary.catch(() => null);
  return root === null ? null : readFile(new URL(path, root)).catch(() => null);
}

interface EditStateElement extends HTMLElement {
  json?: () => string;
}

interface CameraStateElement extends HTMLElement {
  waitForCompletion?: (
    scope: "interaction" | "camera" | "render",
    timeoutMs: number,
  ) => Promise<string>;
}

export function waitForEditor(
  page: Page,
  scope: "interaction" | "camera" | "render" = "interaction",
): Promise<string> {
  return page.locator("#camera-state").evaluate(
    async (element: CameraStateElement, args) => {
      if (!element.waitForCompletion) throw new Error("the editor completion signal is missing");
      return element.waitForCompletion(args.scope, args.timeoutMs);
    },
    { scope, timeoutMs: READY_TIMEOUT_MS },
  );
}

export function editStateText(page: Page): Promise<string> {
  return page
    .locator("#edit-state")
    .evaluate((element: EditStateElement) => element.json?.() ?? "");
}

export function pinnedLdrawFetch(): FetchFunction {
  return async (url) => {
    const path = pinnedLdrawPath(url);
    const bytes = path === undefined ? null : await pinnedFile(path);
    return bytes === null ? new Response(null, { status: HTTP_NOT_FOUND }) : new Response(bytes);
  };
}
const LDRAW_PATH = /^\/[^/]+\/[^/]+\/[0-9a-f]{40}\/ldraw\/(?<path>.+)$/u;
const LIBRARY_FOLDERS = ["p/8/", "p/48/", "parts/", "p/"] as const;
const BUNDLE_MODEL_RECORD = /\/standard\/model-[^/]+\.json$/u;

export interface RawLibrary {
  served(): number;
}

export interface ScreenPoint {
  readonly sx: number;
  readonly sy: number;
}

export interface LatticePoint {
  readonly x: number;
  readonly z: number;
}

export interface Pose {
  readonly item: string;
  readonly x: number;
  readonly z: number;
  readonly yPlates: number;
  readonly rot: number;
}

export interface Box {
  readonly minX: number;
  readonly minY: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly maxZ: number;
}

export interface PlanFootprint {
  readonly ref: string;
  readonly box: Box;
}

export interface TrackEnd {
  readonly xLdu: number;
  readonly yPlates: number;
  readonly zLdu: number;
  readonly heading: number;
}

export interface LaidTrackPiece {
  readonly index: number;
  readonly ref: string;
  readonly heading: number;
  readonly position: ReadonlyArray<string>;
  readonly yPlates: number;
  readonly color?: number;
}

export interface TrackChoice {
  readonly kind: string;
  readonly pieces: number;
  readonly joins: boolean;
}

export interface LoopOffer {
  readonly pieces: number;
  readonly label: string;
  readonly text: string;
}

export interface ModelTrack {
  readonly pieces: number;
  readonly runFrame: number;
  readonly offField: number;
  readonly unanchored: number;
}

export interface PlayState {
  readonly status: string;
  readonly xLdu: number;
  readonly zLdu: number;
  readonly bogiesOff: number;
  readonly derailSpeed: number;
}

export interface TrackCounts {
  readonly pieces: number;
  readonly openEnds: number;
  readonly joins: number;
  readonly lastCommit: string;
}

export interface ModelBake {
  readonly id: string;
  readonly lattice: unknown;
  readonly cells: unknown;
}

export interface ModelImport {
  readonly status: string;
  readonly item: string;
  readonly text: string;
}

export interface CatalogEntry {
  readonly id: string;
  readonly label: string;
  readonly section: string;
}

export interface CameraView {
  readonly targetX: number;
  readonly targetY: number;
  readonly targetZ: number;
  readonly distance: number;
  readonly yaw: number;
  readonly pitch: number;
}

interface PlacementColumns {
  readonly refId: ReadonlyArray<number>;
  readonly x: ReadonlyArray<number>;
  readonly z: ReadonlyArray<number>;
  readonly yPlates: ReadonlyArray<number>;
  readonly rot: ReadonlyArray<number>;
}

export interface TrackRoute {
  readonly from: TrackEnd;
  readonly to: TrackEnd;
}

interface CrossingRamp {
  readonly part: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly rot: number;
  readonly studMates: number;
}

export interface LevelCrossing {
  readonly tracks: ReadonlyArray<number>;
  readonly roads: ReadonlyArray<number>;
  readonly roadwayCells: number;
  readonly ramps: ReadonlyArray<CrossingRamp>;
}

interface DumpedMateCount extends Omit<HoverMateCount, "jointIds"> {
  readonly jointIds: ReadonlyArray<number>;
}

export interface DumpedPlacementHover extends Omit<PlacementHover, "mates" | "turnMates"> {
  readonly mates: ReadonlyArray<DumpedMateCount>;
  readonly turnMates: ReadonlyArray<DumpedMateCount>;
}

export interface HoverState {
  readonly x: number;
  readonly z: number;
  readonly yPlates: number;
  readonly placement: DumpedPlacementHover | null;
}

export interface LayoutModuleState {
  readonly state: string;
  readonly protocol?: number;
  readonly plugins?: ReadonlyArray<{ readonly id: string; readonly format: number }>;
}

interface EditState {
  readonly engine: { readonly layout: LayoutModuleState };
  readonly placementMode: PlacementMode;
  readonly placementModeOverride: boolean;
  readonly hover: HoverState | null;
  readonly world: {
    readonly covers: ReadonlyArray<{ readonly id: string }>;
    readonly frameShifts: ReadonlyArray<readonly [number, number, number]>;
    readonly refs: ReadonlyArray<string>;
    readonly placements: PlacementColumns;
    readonly laidTrack: ReadonlyArray<LaidTrackPiece>;
    readonly trackEnds: ReadonlyArray<TrackEnd>;
    readonly bakes: ReadonlyArray<ModelBake>;
    readonly studChecks: number;
    readonly rampPreviewParts: number;
    readonly crossings: ReadonlyArray<LevelCrossing>;
  };
  readonly routes: ReadonlyArray<TrackRoute>;
}

export type VenueList = "rooms" | "obstacles" | "aisles";

export interface PlanRect {
  readonly x: number;
  readonly z: number;
  readonly width: number;
  readonly depth: number;
}

export interface PlanRegion {
  readonly id: string;
  readonly name: string;
  readonly originChunkX: number;
  readonly originChunkZ: number;
  readonly maxOverhangMm: number;
  readonly maxReachMm: number;
  readonly footprint: {
    readonly roomWidthMm: number;
    readonly roomDepthMm: number;
    readonly tables: ReadonlyArray<{
      readonly id: string;
      readonly number: number;
      readonly name: string;
      readonly rect: PlanRect;
      readonly heightMm: number;
      readonly typeId?: number;
    }>;
    readonly rooms: ReadonlyArray<PlanArea>;
    readonly obstacles: ReadonlyArray<PlanArea & { readonly kind: string }>;
    readonly aisles: ReadonlyArray<PlanArea & { readonly side: string }>;
  };
}

interface PlanArea {
  readonly id: string;
  readonly name: string;
  readonly rect: PlanRect;
}

export interface PlanRow {
  readonly rule: string;
  readonly severity: string;
  readonly message: string;
}

interface PlanState {
  readonly plans: ReadonlyArray<PlanRegion>;
  readonly placements: ReadonlyArray<PlanFootprint>;
  readonly tableTopY: number;
  readonly checks: ReadonlyArray<{
    readonly issues: ReadonlyArray<PlanRow>;
    readonly tables: ReadonlyArray<{
      readonly surface: {
        readonly minX: number;
        readonly minZ: number;
        readonly maxX: number;
        readonly maxZ: number;
      };
    }>;
  }>;
}

function column(values: ReadonlyArray<number>, index: number): number {
  const value = values[index];
  if (value === undefined) throw new Error(`placement column has no row ${index}`);
  return value;
}

export async function layoutIdle(page: Page): Promise<void> {
  await expect(page.locator(".editor")).toHaveAttribute("data-layout-worker", "idle", {
    timeout: LAYOUT_IDLE_MS,
  });
}

export function isStudAligned(ldu: number): boolean {
  return Number.isInteger(ldu / STUD);
}

export function byPosition(a: Pose, b: Pose): number {
  return a.x - b.x || a.z - b.z || a.yPlates - b.yPlates;
}

export async function planTableCentre(page: Page, plan: number): Promise<LatticePoint> {
  let surface:
    | { readonly minX: number; readonly minZ: number; readonly maxX: number; readonly maxZ: number }
    | undefined;
  await expect
    .poll(
      async () => {
        const text = await page.locator("#plan-state").textContent();
        if (!text) return false;
        const state: PlanState = JSON.parse(text);
        surface = state.checks[plan]?.tables[0]?.surface;
        return surface !== undefined;
      },
      { message: `plan ${plan} has no table`, timeout: LAYOUT_IDLE_MS },
    )
    .toBe(true);
  if (!surface) throw new Error(`plan ${plan} has no table`);
  return {
    x: Math.round((surface.minX + surface.maxX) / 2 / STUD) * STUD,
    z: Math.round((surface.minZ + surface.maxZ) / 2 / STUD) * STUD,
  };
}

export async function startEmpty(page: Page): Promise<void> {
  const welcome = page.locator(".welcome");
  if ((await welcome.count()) === 0) return;
  await welcome.locator('[data-action="start-empty"]').click();
  await expect(welcome).toHaveCount(0);
}

async function fileChooserInterceptionStarted(page: Page): Promise<void> {
  await page.evaluate(() => undefined);
}

export async function fileChooserOpenedBy(
  page: Page,
  open: () => Promise<unknown>,
): Promise<FileChooser> {
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    fileChooserInterceptionStarted(page).then(open),
  ]);
  return chooser;
}

export async function chooseFromFileMenu(page: Page, action: string): Promise<void> {
  await page.locator(".menubar .menu-button", { hasText: "File" }).click();
  await page.locator(`.menu-list [data-action="${action}"]`).click();
}

export async function newWorldFromFileMenu(page: Page, name: string): Promise<void> {
  await chooseFromFileMenu(page, "new-world");
  await page.locator(".worlds-dialog").getByLabel("New world").fill(name);
  await page.locator(".worlds-dialog .world-new button[type=submit]").click();
  await expect(page.locator(".world-title-name")).toHaveText(name);
  await expect(page.locator(".worlds-dialog")).toHaveCount(0);
}

export async function openWorldSection(page: Page): Promise<Locator> {
  const section = page.locator(".world-menu");
  if ((await section.getAttribute("open")) === null) await section.locator("> summary").click();
  return section;
}

export async function chooseShellMode(page: Page, mode: ShellMode): Promise<void> {
  await page.locator(`.mode-switch [data-action="${mode}-mode"]`).click();
  await expect(page.locator(".editor")).toHaveAttribute("data-shell-mode", mode);
}

export async function openMinimap(page: Page): Promise<void> {
  const minimap = page.locator(".minimap");
  if ((await minimap.getAttribute("open")) === null) {
    await minimap.locator(":scope > summary").click();
  }
  await expect(minimap).toHaveAttribute("open", "");
}

export type DrawerToggle = "toggle-library" | "toggle-side-drawer";

export async function showDrawer(page: Page, toggle: DrawerToggle): Promise<void> {
  const button = page.locator(`.toolstrip [data-action="${toggle}"]`);
  if ((await button.count()) === 0) return;
  if ((await button.getAttribute("aria-expanded")) === "false") await button.click();
  await expect(button).toHaveAttribute("aria-expanded", "true");
}

export async function closeDrawers(page: Page): Promise<void> {
  for (const open of await page.locator('.drawer-toggles [aria-expanded="true"]').all()) {
    await open.click();
  }
}

const Z_COEFFICIENT = 4;

export function shiftedPosition(position: ReadonlyArray<string>, dx: number, dz: number): string[] {
  return position.map((coefficient, k) => {
    const shift = k === 0 ? dx : k === Z_COEFFICIENT ? dz : 0;
    return (BigInt(coefficient) + BigInt(shift / STUD)).toString();
  });
}

function libraryReference(path: string): string {
  const folder = LIBRARY_FOLDERS.find((candidate) => path.startsWith(candidate));
  return folder === undefined ? path : path.slice(folder.length);
}

async function pinned(path: string): Promise<boolean> {
  const held = await Promise.all(
    PINNED_LDRAW.map((root) =>
      access(new URL(path, root)).then(
        () => true,
        () => false,
      ),
    ),
  );
  return held.includes(true);
}

async function unpinnedReference(path: string): Promise<string | null> {
  const reference = libraryReference(path);
  const places = [reference, ...LIBRARY_FOLDERS.map((folder) => `${folder}${reference}`)];
  const held = await Promise.all(places.map(pinned));
  return held.includes(true) ? null : reference;
}

export async function serveLdrawLibrary(context: BrowserContext): Promise<RawLibrary> {
  let served = 0;
  const usersOwnParts = UsersOwnParts.of(context);
  const reported = new Set<string>();
  await context.route(GITHUB_RAW, async (route) => {
    const url = route.request().url();
    const path = pinnedLdrawPath(url);
    const text = path === undefined ? undefined : (await pinnedFile(path))?.toString("utf8");
    if (text !== undefined) {
      served += 1;
      await route.fulfill({ status: 200, body: text });
      return;
    }
    const missing = path === undefined ? url : await unpinnedReference(path);
    if (missing !== null && !usersOwnParts.has(missing) && !reported.has(missing)) {
      reported.add(missing);
      expect
        .soft(false, `the editor asked for ${path ?? url}, which no pinned LDraw closure holds`)
        .toBe(true);
    }
    await route.fulfill({ status: HTTP_NOT_FOUND });
  });
  return { served: () => served };
}

const pointerTracking = new WeakSet<Page>();

export class EditorPage {
  readonly root: Locator;
  private readonly canvas: Locator;
  private readonly stateDump: Locator;
  private readonly samples: GroundSample[] = [];
  private map: GroundMap | null = null;
  private mappedView = "";
  private mappedPlane = "";

  private constructor(
    readonly page: Page,
    private readonly bake: ServedBake,
  ) {
    this.root = page.locator(".editor");
    this.canvas = page.locator("canvas.scene");
    this.stateDump = page.locator("#edit-state");
  }

  static async open(page: Page, query = "", api: GraphicsApi = "webgl2"): Promise<EditorPage> {
    const editor = await EditorPage.load(page, query, api);
    await startEmpty(page);
    return editor;
  }

  static async openStarter(
    page: Page,
    starter: string,
    api: GraphicsApi = "webgl2",
  ): Promise<EditorPage> {
    await serveLdrawLibrary(page.context());
    const editor = await EditorPage.load(page, "", api);
    const welcome = page.locator(".welcome");
    await welcome.locator(`[data-starter="${starter}"]`).click();
    await expect(welcome).toHaveCount(0, { timeout: READY_TIMEOUT_MS });
    await editor.waitForFarTierAndMeshesSettled();
    return editor;
  }

  private static async load(page: Page, query: string, api: GraphicsApi): Promise<EditorPage> {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const bake = await ServedBake.install(page.context());
    if (!pointerTracking.has(page)) {
      await page.addInitScript(trackGroundPointerInput);
      pointerTracking.add(page);
    }
    await page.goto(
      `/?api=${api}&state=1&dev=1&openingDistance=${WORKING_VIEW_DISTANCE_LDU}${query}`,
      { waitUntil: "domcontentloaded" },
    );
    const editor = new EditorPage(page, bake);
    await expect(editor.root).toHaveAttribute("data-status", SETTLED_STATUS, {
      timeout: READY_TIMEOUT_MS,
    });
    const shown = await page.locator(".editor .error").allInnerTexts();
    expect(await editor.root.getAttribute("data-status"), [...shown, ...errors].join("\n")).toBe(
      "ready",
    );
    await editor.worldOpened();
    await expect(page.locator("html")).toHaveAttribute("data-opening-distance", "applied", {
      timeout: READY_TIMEOUT_MS,
    });
    return editor;
  }

  async worldOpened(): Promise<void> {
    await expect(this.root).toHaveAttribute("data-opening", "", { timeout: READY_TIMEOUT_MS });
  }

  private async settle(): Promise<void> {
    await this.layoutIdle();
    await waitForEditor(this.page);
  }

  async layoutIdle(): Promise<void> {
    await layoutIdle(this.page);
  }

  async saved(): Promise<void> {
    await expect(this.root).toHaveAttribute("data-unsaved", "0");
    await expect(this.root).toHaveAttribute("data-save", "saved");
  }

  async reload(): Promise<void> {
    await this.page.reload({ waitUntil: "domcontentloaded" });
    await this.reopened();
  }

  async reopened(): Promise<void> {
    await expect(this.root).toHaveAttribute("data-status", SETTLED_STATUS, {
      timeout: READY_TIMEOUT_MS,
    });
    expect(await this.root.getAttribute("data-status")).toBe("ready");
    await this.worldOpened();
  }

  async waitForFarTierAndMeshesSettled(): Promise<void> {
    await expect(this.root).not.toHaveAttribute("data-far-tier", "loading", {
      timeout: READY_TIMEOUT_MS,
    });
    await expect(this.root).toHaveAttribute("data-meshes", "settled", {
      timeout: READY_TIMEOUT_MS,
    });
    await this.settle();
  }

  async hud(label: string): Promise<string> {
    await this.layoutIdle();
    return this.page.evaluate((wanted) => {
      for (const row of document.querySelectorAll(".editor-hud dl > div")) {
        if (row.querySelector("dt")?.textContent === wanted) {
          return row.querySelector("dd")?.textContent ?? "";
        }
      }
      return "";
    }, label);
  }

  async steadyTriangles(): Promise<number> {
    let triangles = 0;
    await expect
      .poll(
        async () => {
          triangles = Number((await this.steadyHud("Drawn triangles")).replaceAll(",", ""));
          return triangles;
        },
        { timeout: READY_TIMEOUT_MS },
      )
      .toBeGreaterThan(0);
    return triangles;
  }

  async steadyHud(label: string): Promise<string> {
    let value = "";
    await expect
      .poll(
        async () => {
          await waitForEditor(this.page, "render");
          value = await this.hud(label);
          return value;
        },
        { timeout: READY_TIMEOUT_MS },
      )
      .not.toBe("");
    return value;
  }

  async canvasCentre(): Promise<ScreenPoint> {
    const box = await this.canvas.boundingBox();
    if (!box) throw new Error("the editor canvas is not laid out");
    return { sx: box.x + box.width / 2, sy: box.y + box.height / 2 };
  }

  private async onCanvas(point: ScreenPoint): Promise<boolean> {
    return this.page.evaluate(
      ({ sx, sy }) => document.elementFromPoint(sx, sy)?.matches("canvas.scene") ?? false,
      point,
    );
  }

  async screenOfPoint(x: number, y: number, z: number): Promise<ScreenPoint> {
    return (await this.projection())(x, y, z);
  }

  private async projection(): Promise<(x: number, y: number, z: number) => ScreenPoint> {
    const map = await this.groundMap();
    const view: CameraView = JSON.parse(this.mappedView);
    const eyeX = view.targetX + Math.cos(view.pitch) * Math.cos(view.yaw) * view.distance;
    const eyeY = view.targetY + Math.sin(view.pitch) * view.distance;
    const eyeZ = view.targetZ + Math.cos(view.pitch) * Math.sin(view.yaw) * view.distance;
    return (x, y, z) => {
      const toGround = eyeY / (eyeY - y);
      return map.screenOf(eyeX + (x - eyeX) * toGround, eyeZ + (z - eyeZ) * toGround);
    };
  }

  async placementsOffCanvas(): Promise<ReadonlyArray<string>> {
    const project = await this.projection();
    const footprints = await this.footprints();
    if (footprints.length === 0) throw new Error("nothing is placed, so nothing can be off canvas");
    const corners = footprints.flatMap(({ ref, box }) =>
      [box.minX, box.maxX].flatMap((x) =>
        [box.minY, box.maxY].flatMap((y) =>
          [box.minZ, box.maxZ].map((z) => ({ ref, ...project(x, y, z) })),
        ),
      ),
    );
    return this.page.evaluate(
      (points) => [
        ...new Set(
          points
            .filter(({ sx, sy }) => {
              const under = document
                .elementsFromPoint(sx, sy)
                .find((element) => !element.closest(".train-tags"));
              return !under?.matches("canvas.scene");
            })
            .map(({ ref }) => ref),
        ),
      ],
      corners,
    );
  }

  async hoverAt(point: ScreenPoint): Promise<LatticePoint | null> {
    await this.page.mouse.move(point.sx, point.sy);
    await this.layoutIdle();
    const value = await this.root.getAttribute("data-hover");
    if (!value) return null;
    const [x, z] = value.split(",").map(Number);
    if (x === undefined || z === undefined) throw new Error(`unreadable hover "${value}"`);
    return { x, z };
  }

  private async readoutPlane(): Promise<string> {
    return this.root.evaluate((root) => {
      if (root.getAttribute("data-mode") !== "track") return "ground";
      const plates = document
        .querySelector("[data-drawing-plates]")
        ?.getAttribute("data-drawing-plates");
      return `track drawn ${plates ?? "unknown"} plates up`;
    });
  }

  private async groundMap(): Promise<GroundMap> {
    const view = await this.viewAtRest();
    const plane = await this.readoutPlane();
    if (this.map && view === this.mappedView && plane === this.mappedPlane) return this.map;
    this.samples.length = 0;
    const centre = await this.canvasCentre();
    for (const step of SAMPLE_STEPS_PX) {
      this.samples.push(
        ...(await sampleGround(
          this.page,
          SAMPLE_GRID.flatMap((gx) =>
            SAMPLE_GRID.map((gy) => ({ sx: centre.sx + gx * step, sy: centre.sy + gy * step })),
          ),
        )),
      );
      if (samplesSpanRows(this.samples)) break;
    }
    if ((await this.viewAtRest()) !== view) {
      throw new Error("the camera moved while the harness sampled the ground under the cursor");
    }
    const map = fitGroundMap(this.samples);
    this.map = map;
    this.mappedView = view;
    this.mappedPlane = plane;
    return map;
  }

  async topFaceCentre(box: Box): Promise<ScreenPoint> {
    const view: CameraView = JSON.parse(
      (await this.page.locator("#camera-state").textContent()) ?? "",
    );
    const forwardX = -Math.cos(view.pitch) * Math.cos(view.yaw);
    const forwardY = -Math.sin(view.pitch);
    const forwardZ = -Math.cos(view.pitch) * Math.sin(view.yaw);
    const eyeX = view.targetX - forwardX * view.distance;
    const eyeY = view.targetY - forwardY * view.distance;
    const eyeZ = view.targetZ - forwardZ * view.distance;
    const toTable = eyeY / (eyeY - box.maxY);
    const tableX = eyeX + ((box.minX + box.maxX) / 2 - eyeX) * toTable;
    const tableZ = eyeZ + ((box.minZ + box.maxZ) / 2 - eyeZ) * toTable;
    const x = Math.round(tableX / STUD) * STUD;
    const nearZ = Math.floor(tableZ / STUD) * STUD;
    const near = await this.screenOf({ x, z: nearZ });
    const far = await this.screenOf({ x, z: nearZ + STUD });
    const along = (tableZ - nearZ) / STUD;
    return { sx: near.sx + (far.sx - near.sx) * along, sy: near.sy + (far.sy - near.sy) * along };
  }

  async screenOf(target: LatticePoint): Promise<ScreenPoint> {
    for (let attempt = 0; attempt < SEEK_ATTEMPTS; attempt++) {
      const point = (await this.groundMap()).screenOf(target.x, target.z);
      if (!(await this.onCanvas(point))) {
        throw new Error(`${target.x}, ${target.z} LDU is off screen or under a panel`);
      }
      const hover = await this.hoverAt(point);
      if (hover?.x === target.x && hover.z === target.z) return point;
      this.samples.push(
        ...(await sampleGround(
          this.page,
          LOCAL_SAMPLES_PX.flatMap((dx) =>
            LOCAL_SAMPLES_PX.map((dy) => ({ sx: point.sx + dx, sy: point.sy + dy })),
          ),
        )),
      );
      this.map = fitGroundMap(this.samples);
    }
    throw new Error(`no screen point reads ${target.x}, ${target.z} LDU`);
  }

  private async viewAtRest(): Promise<string> {
    return waitForEditor(this.page, "camera");
  }

  async openStats(): Promise<Locator> {
    await showDrawer(this.page, "toggle-side-drawer");
    const stats = this.page.locator(".editor-hud");
    if ((await stats.getAttribute("open")) === null) await stats.locator("> summary").click();
    await expect(stats).toHaveAttribute("open", "");
    return stats;
  }

  async chooseMode(mode: ShellMode): Promise<void> {
    await chooseShellMode(this.page, mode);
    await this.viewAtRest();
  }

  async goTo(target: LatticePoint): Promise<void> {
    await this.openStats();
    await this.page.getByLabel("Go to x (LDU)").fill(String(target.x));
    await this.page.getByLabel("Go to z (LDU)").fill(String(target.z));
    await this.page.getByRole("button", { name: "Go to x, z" }).click();
    await closeDrawers(this.page);
    await this.settle();
  }

  async zoomAt(target: LatticePoint, wheelDelta: number): Promise<void> {
    const point = await this.screenOf(target);
    await this.page.mouse.move(point.sx, point.sy);
    await this.page.mouse.wheel(0, wheelDelta);
    await this.viewAtRest();
  }

  async zoom(wheelDelta: number): Promise<void> {
    const centre = await this.canvasCentre();
    await this.page.mouse.move(centre.sx, centre.sy);
    await this.page.mouse.wheel(0, wheelDelta);
    await this.viewAtRest();
  }

  async catalog(): Promise<ReadonlyArray<CatalogEntry>> {
    return this.page.locator(".palette [data-section] [data-item]").evaluateAll((buttons) =>
      buttons.flatMap((button) => {
        const id = button.getAttribute("data-item");
        const section = button.closest("[data-section]")?.getAttribute("data-section");
        const label = button.getAttribute("aria-label") ?? button.textContent ?? "";
        return id && section ? [{ id, label, section }] : [];
      }),
    );
  }

  private async openTrackInspector(): Promise<void> {
    if ((await this.root.getAttribute("data-mode")) !== "track") {
      await this.page.locator('[data-action="draw-track"]').click();
      await expect(this.root).toHaveAttribute("data-mode", "track");
    }
    await showDrawer(this.page, "toggle-side-drawer");
    const dock = this.page.locator('.side-panel [data-action="toggle-side-panel"]');
    if ((await dock.count()) > 0 && (await dock.getAttribute("aria-expanded")) === "false") {
      await dock.click();
    }
    const section = this.page.locator(".track-tool-section");
    if ((await section.getAttribute("open")) === null) {
      await section.locator("> summary").click();
    }
  }

  async chooseTrackSystem(brush: string): Promise<void> {
    await this.openTrackInspector();
    const category = this.page.locator(`.track-tool-section [data-brush="${brush}"]`);
    await category.click();
    await expect(category).toHaveAttribute("aria-checked", "true");
    await showDrawer(this.page, "toggle-library");
  }

  private async revealTrackItem(item: string): Promise<void> {
    const button = this.page.locator(`.palette [data-item="${item}"]`);
    if (!item.startsWith(TRACK_ITEM_PREFIX) || (await button.count()) > 0) return;
    await this.openTrackInspector();
    const systems = this.page.locator(".track-tool-section [data-brush]");
    const count = await systems.count();
    for (let system = 0; system < count; system++) {
      await showDrawer(this.page, "toggle-side-drawer");
      await systems.nth(system).click();
      if ((await button.count()) > 0) {
        await showDrawer(this.page, "toggle-library");
        return;
      }
    }
    throw new Error(`no track system lists ${item}`);
  }

  async pick(item: string): Promise<void> {
    if (item.startsWith("track:")) {
      await this.openTrackInspector();
      const brush = TRACK_TOOL_BRUSHES[item] ?? item;
      const mapped = this.page.locator(`.track-tool-section [data-brush="${brush}"]`);
      const choice =
        (await mapped.count()) > 0
          ? mapped
          : this.page.locator(`.track-tool-section [data-brush="${item}"]`);
      await choice.click();
      await expect(choice).toHaveAttribute("aria-checked", "true");
      await expect(this.root).toHaveAttribute("data-mode", "track");
      await closeDrawers(this.page);
      return;
    }
    await showDrawer(this.page, "toggle-library");
    await this.revealTrackItem(item);
    const button = this.page.locator(`.palette [data-item="${item}"]`);
    if ((await button.count()) === 0) await this.chooseShelfColor(item);
    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "true");
  }

  private async chooseShelfColor(item: string): Promise<void> {
    const [group, color] = item.split("@");
    const shelf = this.page.locator(`.palette-section:has(.palette-row[data-group="${group}"])`);
    await shelf.locator(".section-color .color-choice-button").click();
    await shelf.locator(`.palette-color[data-color="${color}"]`).click();
  }

  async choose(item: string): Promise<void> {
    await this.pick(item);
    await expect(this.stateDump).not.toHaveAttribute("data-held-tables", "loading");
  }

  async holdModel(item: string): Promise<string | null> {
    await showDrawer(this.page, "toggle-library");
    const button = this.page.locator(`.palette [data-item="${item}"]`);
    const refusal = this.page.locator(".world-menu p.error");
    const refusalText = async () =>
      (await refusal.count()) > 0 ? await refusal.textContent() : null;
    const before = await refusalText();
    await button.click();
    await expect
      .poll(
        async () =>
          ((await this.stateDump.getAttribute("data-held-item")) === item &&
            (await this.heldTables()) === "ready") ||
          (await refusalText()) !== before,
        { timeout: MODEL_IMPORT_TIMEOUT_MS },
      )
      .toBe(true);
    const after = await refusalText();
    await this.escape();
    return after === before ? null : after;
  }

  async heldTables(): Promise<string | null> {
    return this.stateDump.getAttribute("data-held-tables");
  }

  async toolHud(): Promise<string> {
    await this.layoutIdle();
    return this.page.evaluate(() =>
      [".tool-hud", ".placement-chip:not([hidden])"]
        .map((selector) => document.querySelector(selector)?.textContent ?? "")
        .join(" "),
    );
  }

  async holdModelRecords(): Promise<() => void> {
    const { promise: released, resolve: release } = Promise.withResolvers<void>();
    await this.page.context().route(
      (url) => BUNDLE_MODEL_RECORD.test(url.pathname),
      async (route) => {
        await released;
        await route.continue();
      },
    );
    return release;
  }

  async escape(): Promise<void> {
    await this.page.keyboard.press("Escape");
    await this.settle();
  }

  async press(key: string): Promise<void> {
    await this.page.keyboard.press(key);
    await this.settle();
  }

  async clickAt(target: LatticePoint): Promise<void> {
    const point = await this.screenOf(target);
    await this.page.mouse.click(point.sx, point.sy);
    await this.settle();
  }

  async turnGhostTo(rot: number): Promise<void> {
    for (let turn = 0; turn < QUARTER_TURNS; turn++) {
      if ((await this.root.getAttribute("data-ghost-rot")) === String(rot)) return;
      await this.press("r");
    }
    throw new Error(`the ghost never reached rotation ${rot}`);
  }

  async aim(item: string, target: LatticePoint, rot = 0): Promise<ScreenPoint> {
    await this.escape();
    const point = await this.screenOf(target);
    await this.choose(item);
    await this.turnGhostTo(rot);
    expect(await this.hoverAt(point), `${item} is aimed at ${target.x}, ${target.z}`).toEqual({
      x: target.x,
      z: target.z,
    });
    return point;
  }

  async dragOnto(source: Locator, point: ScreenPoint): Promise<void> {
    const box = await this.canvas.boundingBox();
    if (!box) throw new Error("the editor canvas is not laid out");
    await source.dragTo(this.canvas, {
      targetPosition: { x: point.sx - box.x, y: point.sy - box.y },
    });
    await this.settle();
  }

  async placeAt(item: string, target: LatticePoint, rot = 0): Promise<void> {
    const point = await this.aim(item, target, rot);
    await this.page.mouse.click(point.sx, point.sy);
    await this.settle();
    await expect(this.stateDump).toHaveAttribute("data-held-queued", "0", {
      timeout: READY_TIMEOUT_MS,
    });
  }

  async select(target: LatticePoint): Promise<string> {
    await this.escape();
    await this.clickAt(target);
    return (await this.root.getAttribute("data-selection")) ?? "";
  }

  async selectReady(target: LatticePoint, item: string): Promise<string> {
    await this.escape();
    await expect(this.root).toHaveAttribute("data-meshes", "settled", {
      timeout: READY_TIMEOUT_MS,
    });
    await expect(this.root).toHaveAttribute("data-gesture", "");
    const point = await this.screenOf(target);
    await expect
      .poll(
        async () => {
          await this.page.mouse.move(point.sx + 1, point.sy);
          await this.page.mouse.move(point.sx, point.sy);
          return (await this.root.getAttribute("data-hover-pick")) ?? "";
        },
        { timeout: READY_TIMEOUT_MS },
      )
      .toBe(item);
    await this.page.mouse.click(point.sx, point.sy);
    let selected = "";
    await expect
      .poll(
        async () => {
          selected = (await this.root.getAttribute("data-selection")) ?? "";
          await this.settle();
          const again = (await this.root.getAttribute("data-selection")) ?? "";
          return selected !== "" && selected === again;
        },
        { timeout: READY_TIMEOUT_MS },
      )
      .toBe(true);
    return selected;
  }

  async undo(): Promise<void> {
    await this.press("Control+z");
  }

  async redo(): Promise<void> {
    await this.press("Control+Shift+z");
  }

  async itemStuds(item: string): Promise<{ readonly wide: number; readonly deep: number }> {
    const meta = await this.itemMeta(item);
    const match = STUDS_META.exec(meta);
    if (!match) throw new Error(`the palette gives no stud size for ${item}: "${meta}"`);
    return { wide: Number(match[1]), deep: Number(match[2]) };
  }

  async pieceStuds(item: string): Promise<number> {
    const meta = await this.itemMeta(item);
    const match = PIECE_LENGTH_META.exec(meta);
    if (!match) throw new Error(`the palette gives no length for ${item}: "${meta}"`);
    return Number(match[1]);
  }

  private async itemMeta(item: string): Promise<string> {
    await this.revealTrackItem(item);
    return this.page
      .locator(`.palette [data-item="${item}"]`)
      .evaluate(
        (button) =>
          button.querySelector(".catalog-meta")?.textContent ??
          button.closest(".palette-row")?.querySelector(".palette-size")?.textContent ??
          "",
      );
  }

  async snapState(): Promise<string> {
    await this.layoutIdle();
    return (await this.root.getAttribute("data-snap-state")) ?? "";
  }

  async dragTrack(from: LatticePoint, to: LatticePoint): Promise<TrackCounts> {
    const a = await this.screenOf(from);
    const b = await this.screenOf(to);
    await this.page.mouse.move(a.sx, a.sy);
    await this.settle();
    await this.page.mouse.down();
    for (let step = 1; step <= DRAG_STEPS; step++) {
      const t = step / DRAG_STEPS;
      await this.page.mouse.move(a.sx + (b.sx - a.sx) * t, a.sy + (b.sy - a.sy) * t);
    }
    await this.page.mouse.up();
    await this.piersPlaced();
    return this.trackCounts();
  }

  async strokeTrack(points: ReadonlyArray<LatticePoint>): Promise<TrackCounts> {
    const [first, ...rest] = points;
    if (!first) throw new Error("a stroke has at least one point");
    const start = await this.screenOf(first);
    const map = await this.groundMap();
    await this.page.mouse.move(start.sx, start.sy);
    await this.settle();
    await this.page.mouse.down();
    for (const point of rest) {
      const at = map.screenOf(point.x, point.z);
      await this.page.mouse.move(at.sx, at.sy);
    }
    await this.page.mouse.up();
    await this.piersPlaced();
    return this.trackCounts();
  }

  async toolHint(): Promise<string> {
    await this.layoutIdle();
    const said = await this.page.evaluate(() =>
      [".tool-hud", ".placement-chip:not([hidden])"]
        .map((selector) => document.querySelector<HTMLElement>(selector)?.innerText ?? "")
        .join(" "),
    );
    return said.replaceAll("\n", " ");
  }

  async dragFrom(from: LatticePoint, ...through: ReadonlyArray<LatticePoint>): Promise<void> {
    const points = [await this.screenOf(from)];
    for (const target of through) points.push(await this.screenOf(target));
    const [start] = points;
    if (!start) throw new Error("a drag needs a start");
    await this.page.mouse.move(start.sx, start.sy);
    await this.settle();
    await this.page.mouse.down();
    for (let leg = 1; leg < points.length; leg++) {
      const a = points[leg - 1] ?? start;
      const b = points[leg] ?? start;
      for (let step = 1; step <= DRAG_STEPS; step++) {
        const t = step / DRAG_STEPS;
        await this.page.mouse.move(a.sx + (b.sx - a.sx) * t, a.sy + (b.sy - a.sy) * t);
      }
    }
    await this.settle();
    await this.page.mouse.up();
    await this.settle();
  }

  async throwSelectedSwitch(): Promise<void> {
    await this.page.locator('.selection-panel [data-action="throw-switch"]').click();
    await this.settle();
  }

  async swapSelectedSwitchHand(): Promise<void> {
    await this.page.locator('.selection-panel [data-action="flip-switch"]').click();
    await this.settle();
  }

  async shiftClickAt(target: LatticePoint): Promise<void> {
    const point = await this.screenOf(target);
    await this.page.keyboard.down("Shift");
    await this.page.mouse.click(point.sx, point.sy);
    await this.page.keyboard.up("Shift");
    await this.settle();
  }

  async doubleClickAt(target: LatticePoint, modifier: "Shift" | null = null): Promise<void> {
    const point = await this.screenOf(target);
    if (modifier) await this.page.keyboard.down(modifier);
    await this.page.mouse.dblclick(point.sx, point.sy);
    if (modifier) await this.page.keyboard.up(modifier);
    await this.settle();
    await this.viewAtRest();
  }

  async cameraView(): Promise<string> {
    return (await this.page.locator("#camera-state").textContent()) ?? "";
  }

  async restingView(): Promise<string> {
    return this.viewAtRest();
  }

  async restingCameraView(): Promise<CameraView> {
    return JSON.parse(await this.restingView());
  }

  async selectionCount(): Promise<number> {
    await this.layoutIdle();
    return Number(await this.root.getAttribute("data-selection-count"));
  }

  private async piersPlaced(): Promise<void> {
    await this.settle();
    await expect(this.page.locator('[data-placing-piers="true"]')).toHaveCount(0, {
      timeout: MODEL_IMPORT_TIMEOUT_MS,
    });
  }

  async trackCounts(): Promise<TrackCounts> {
    await this.layoutIdle();
    const panel = this.page.locator("section.track-panel");
    const read = async (name: string): Promise<string> =>
      (await panel.getAttribute(`data-${name}`)) ?? "";
    return {
      pieces: Number(await read("track-pieces")),
      openEnds: Number(await read("open-ends")),
      joins: Number(await read("joins")),
      lastCommit: await read("last-commit"),
    };
  }

  async trackChoice(): Promise<TrackChoice | null> {
    await this.layoutIdle();
    const strip = this.page.locator(".track-extend-panel .track-extend");
    if ((await strip.count()) === 0) return null;
    return {
      kind: (await strip.getAttribute("data-choice")) ?? "",
      pieces: Number(await strip.getAttribute("data-choice-pieces")),
      joins: (await strip.getAttribute("data-choice-joins")) === "true",
    };
  }

  private loopsPanel(): Locator {
    return this.page.locator(".track-loops-panel");
  }

  async loopOffers(): Promise<ReadonlyArray<LoopOffer>> {
    await this.layoutIdle();
    const panel = this.loopsPanel();
    await expect
      .poll(
        async () => [
          await panel.getAttribute("data-scanning"),
          await panel.getAttribute("data-waiting"),
        ],
        { timeout: READY_TIMEOUT_MS },
      )
      .toEqual(["false", "0"]);
    return panel.locator("li").evaluateAll((rows) =>
      rows.map((row) => ({
        pieces: Number(row.getAttribute("data-pieces")),
        label: row.querySelector("button")?.textContent ?? "",
        text: row.querySelector("button")?.getAttribute("title") ?? "",
      })),
    );
  }

  async previewLoop(index: number): Promise<void> {
    await this.loopsPanel().locator("li button").nth(index).hover();
    await this.settle();
  }

  async closeLoop(index: number): Promise<TrackCounts> {
    await this.loopsPanel().locator("li button").nth(index).click();
    await this.settle();
    return this.trackCounts();
  }

  async modelTrack(): Promise<ModelTrack> {
    await this.layoutIdle();
    const panel = this.page.locator("section.track-panel");
    return {
      pieces: Number(await panel.getAttribute("data-model-pieces")),
      runFrame: Number(await panel.getAttribute("data-run-frame-pieces")),
      offField: Number(await panel.getAttribute("data-off-field")),
      unanchored: Number(await panel.getAttribute("data-unanchored")),
    };
  }

  async startPlay(): Promise<void> {
    await this.page.keyboard.press("Shift+P");
    await this.page.waitForSelector('section.play-panel[data-play-status="running"]');
  }

  async playState(): Promise<PlayState> {
    const panel = this.page.locator("section.play-panel");
    const read = async (name: string): Promise<string> =>
      (await panel.getAttribute(`data-${name}`)) ?? "";
    return {
      status: await read("play-status"),
      xLdu: Number(await read("train-x")),
      zLdu: Number(await read("train-z")),
      bogiesOff: Number(await read("bogies-off")),
      derailSpeed: Number(await read("derail-speed")),
    };
  }

  async layoutModule(): Promise<LayoutModuleState> {
    await expect
      .poll(async () => (await this.editState()).engine.layout.state, {
        message: "the layout module finishes loading",
        timeout: READY_TIMEOUT_MS,
      })
      .not.toBe("loading");
    return (await this.editState()).engine.layout;
  }

  private async editState(): Promise<EditState> {
    await this.layoutIdle();
    const read = async (): Promise<EditState> => {
      const text = await editStateText(this.page);
      if (!text) throw new Error("the editor state dump is missing; open the editor with state=1");
      const parsed: EditState = JSON.parse(text);
      return parsed;
    };
    let state: EditState | undefined;
    await expect
      .poll(
        async () => {
          state = await read();
          return state.world.studChecks;
        },
        { timeout: MODEL_IMPORT_TIMEOUT_MS },
      )
      .toBe(0);
    if (!state) throw new Error("the editor state dump is missing; open the editor with state=1");
    return state;
  }

  serveLdrawLibrary(): Promise<RawLibrary> {
    return serveLdrawLibrary(this.page.context());
  }

  blockLibraryBake(): () => void {
    return this.bake.block();
  }

  async importModel(file: string): Promise<ModelImport> {
    await UsersOwnParts.of(this.page.context()).learn(file);
    await this.page.locator("input.model-file-import").setInputFiles(file);
    return this.importOutcome(basename(file));
  }

  async importLayout(file: string): Promise<ModelImport> {
    await UsersOwnParts.of(this.page.context()).learn(file);
    await this.page.locator("input.layout-file-import").setInputFiles(file);
    return this.importOutcome(basename(file));
  }

  async importBlueBrickMap(file: string): Promise<ModelImport> {
    await this.page.locator("input.bluebrick-file-import").setInputFiles(file);
    return this.importOutcome(basename(file));
  }

  async dropFile(file: string): Promise<ModelImport> {
    const dropped = { name: basename(file), bytes: [...(await readFile(file))] };
    const transfer = await this.page.evaluateHandle(({ name, bytes }) => {
      const data = new DataTransfer();
      data.items.add(new File([new Uint8Array(bytes)], name));
      return data;
    }, dropped);
    await this.canvas.dispatchEvent("dragover", { dataTransfer: transfer });
    await this.canvas.dispatchEvent("drop", { dataTransfer: transfer });
    return this.importOutcome(dropped.name);
  }

  async openPlanFile(file: string): Promise<void> {
    await UsersOwnParts.of(this.page.context()).learn(file);
    const chooser = this.page.waitForEvent("filechooser");
    await chooseFromFileMenu(this.page, "open-plan");
    await (await chooser).setFiles(file);
  }

  private async importOutcome(name: string): Promise<ModelImport> {
    const status = this.page.locator(
      `.model-import[data-file="${name}"]:not([data-status="importing"]):not([data-status="checking"])`,
    );
    await expect(status).toHaveCount(1, { timeout: MODEL_IMPORT_TIMEOUT_MS });
    if ((await status.getAttribute("data-status")) === PLACEABLE) this.bake.expectIndexServed();
    return {
      status: (await status.getAttribute("data-status")) ?? "",
      item: (await status.getAttribute("data-item")) ?? "",
      text: await status
        .locator("p")
        .first()
        .evaluate((line) => {
          const headline = line.querySelector(":scope > strong")?.textContent ?? null;
          const detail = line.querySelector(":scope > span")?.textContent ?? null;
          if (headline === null) return line.textContent ?? "";
          return detail === null ? headline : `${headline}: ${detail}`;
        }),
    };
  }

  async searchPalette(query: string): Promise<void> {
    await this.page.locator(".palette-search").fill(query);
    await expect(this.page.locator(".palette-ranked")).toHaveAttribute(
      "data-library-status",
      "ready",
      { timeout: READY_TIMEOUT_MS },
    );
  }

  async libraryParts(): Promise<ReadonlyArray<string>> {
    return this.page
      .locator(".palette-ranked [data-library-part]")
      .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-library-part") ?? ""));
  }

  async pickLibraryPart({ number }: LibraryPart, color: number): Promise<ModelImport> {
    const row = this.page.locator(`.palette-ranked [data-library-part="${number}"]`);
    const main = row.locator(".palette-result-main");
    const well = row.locator(".part-color .color-choice-button");
    const refused = this.page.locator(
      `.palette-ranked [data-library-refused="${number}@${color}"]`,
    );
    let partInColor: string | null;
    if ((await well.count()) === 0) {
      partInColor = await main.getAttribute("title");
      if (
        partInColor === null ||
        (await main.getAttribute("data-library-item")) !== `${number}@${color}`
      )
        throw new Error(`the library offers no ${number} in colour ${color}`);
      await main.click();
    } else {
      await well.click();
      const swatch = row.locator(`[data-library-item="${number}@${color}"]`);
      partInColor = await swatch.getAttribute("aria-label");
      if (partInColor === null) {
        throw new Error(`the library offers no ${number} in colour ${color}`);
      }
      await swatch.click();
    }
    await expect
      .poll(
        async () =>
          (await refused.count()) > 0 ||
          (await row.getAttribute("data-library-held")) === `${number}@${color}`,
        { timeout: MODEL_IMPORT_TIMEOUT_MS },
      )
      .toBe(true);
    if ((await refused.count()) > 0) {
      return { status: "refused", item: "", text: (await refused.textContent()) ?? "" };
    }
    this.bake.expectIndexServed();
    const held = await this.page.locator("#edit-state").getAttribute("data-held-item");
    return { status: PLACEABLE, item: held ?? "", text: partInColor };
  }

  async pickAssembly(item: string): Promise<ModelImport> {
    const row = this.page.locator(`.palette-ranked [data-assembly-item="${item}"]`);
    const refused = this.page.locator(`.palette-ranked [data-assembly-refused="${item}"]`);
    await row.click();
    await expect
      .poll(
        async () =>
          (await refused.count()) > 0 || (await row.getAttribute("aria-pressed")) === "true",
        { timeout: MODEL_IMPORT_TIMEOUT_MS },
      )
      .toBe(true);
    if ((await refused.count()) > 0) {
      return { status: "refused", item: "", text: (await refused.textContent()) ?? "" };
    }
    const held = await this.page.locator("#edit-state").getAttribute("data-held-item");
    return { status: PLACEABLE, item: held ?? "", text: (await row.textContent()) ?? "" };
  }

  async searchSets(query: string): Promise<Locator> {
    await this.page.locator(".palette-search").fill(query);
    const sets = this.page.locator(".palette-ranked");
    await expect(sets).toHaveAttribute("data-omr-status", "ready", { timeout: READY_TIMEOUT_MS });
    return sets;
  }

  async pickOmrModel(file: string): Promise<string | null> {
    const model = this.page.locator(`.palette-ranked [data-omr-model="${file}"]`);
    await model.click();
    await expect(model.and(this.page.locator('[aria-busy="true"]'))).toHaveCount(0, {
      timeout: MODEL_IMPORT_TIMEOUT_MS,
    });
    const refused = this.page.locator(`.palette-ranked [data-omr-refused="${file}"]`);
    return (await refused.count()) > 0 ? await refused.textContent() : null;
  }

  async importOwnFileOfSet(set: string, file: string): Promise<ModelImport> {
    await UsersOwnParts.of(this.page.context()).learn(file);
    await this.page
      .locator(`.palette-ranked [data-omr-set="${set}"] input[type="file"]`)
      .setInputFiles(file);
    return this.importOutcome(basename(file));
  }

  async refs(): Promise<ReadonlyArray<string>> {
    return (await this.editState()).world.refs;
  }

  async hoverPlacement(): Promise<DumpedPlacementHover | null> {
    return (await this.editState()).hover?.placement ?? null;
  }

  async hoverState(): Promise<HoverState | null> {
    return (await this.editState()).hover;
  }

  async hoverIn(mode: PlacementMode): Promise<HoverState> {
    await expect
      .poll(async () => (await this.hoverPlacement())?.mode ?? null, {
        message: `the hover is evaluated in ${mode} mode`,
      })
      .toBe(mode);
    const aimed = await this.hoverState();
    await expect
      .poll(
        async () => {
          const placement = await this.hoverPlacement();
          if (!placement) return "no placement hover";
          return [
            ...(placement.settled ? [] : ["settled"]),
            ...(placement.turnSettled ? [] : ["turnSettled"]),
          ].join(" and ");
        },
        {
          message: `the ${mode} hover at cell (${aimed?.x}, ${aimed?.z}) settles; received names the flags still false`,
        },
      )
      .toBe("");
    const hover = await this.hoverState();
    if (!hover?.placement) throw new Error(`no placement hover in ${mode} mode`);
    return hover;
  }

  placementSwitch(): Locator {
    return this.page.getByRole("switch", { name: "Precise placement" });
  }

  async placementModes(): Promise<{
    readonly mode: PlacementMode;
    readonly override: boolean;
  }> {
    const state = await this.editState();
    return { mode: state.placementMode, override: state.placementModeOverride };
  }

  async hoverPlacementAt(item: string, target: LatticePoint): Promise<ScreenPoint> {
    await this.escape();
    const point = await this.screenOf(target);
    await this.choose(item);
    await this.page.mouse.move(point.sx, point.sy);
    await expect
      .poll(() => this.hoverPlacement(), { message: `${item} has a placement hover` })
      .not.toBeNull();
    return point;
  }

  async frameShift(item: string): Promise<readonly [number, number, number]> {
    const { world } = await this.editState();
    const index = world.covers.findIndex(
      (cover) => item === cover.id || item.startsWith(`${cover.id}@`),
    );
    const shift = world.frameShifts[index];
    if (index < 0 || !shift) throw new Error(`${item} has no loaded placeable`);
    return shift;
  }

  async bakes(): Promise<ReadonlyArray<ModelBake>> {
    return (await this.editState()).world.bakes;
  }

  async poses(): Promise<ReadonlyArray<Pose>> {
    const { world } = await this.editState();
    const { placements, refs } = world;
    return placements.refId
      .map((refId, i) => ({
        item: refs[refId] ?? `unknown ref ${refId}`,
        x: column(placements.x, i),
        z: column(placements.z, i),
        yPlates: column(placements.yPlates, i),
        rot: column(placements.rot, i),
      }))
      .toSorted(byPosition);
  }

  async crossings(): Promise<ReadonlyArray<LevelCrossing>> {
    return (await this.editState()).world.crossings;
  }

  async rampPreviewParts(): Promise<number> {
    return (await this.editState()).world.rampPreviewParts;
  }

  async unsupportedTrack(): Promise<number> {
    const panel = this.page.locator("section.track-panel");
    await expect(panel).not.toHaveAttribute("data-unsupported", "");
    return Number(await panel.getAttribute("data-unsupported"));
  }

  async trackEnds(): Promise<ReadonlyArray<TrackEnd>> {
    return (await this.editState()).world.trackEnds;
  }

  async trackRoutes(): Promise<ReadonlyArray<TrackRoute>> {
    return (await this.editState()).routes;
  }

  async trainsOnRails(): Promise<number> {
    return Number(await this.page.locator("section.play-panel").getAttribute("data-trains"));
  }

  async laidTrack(): Promise<ReadonlyArray<LaidTrackPiece>> {
    return (await this.editState()).world.laidTrack;
  }

  private async planState(): Promise<PlanState> {
    const text = await this.page.locator("#plan-state").textContent();
    if (!text) throw new Error("the plan state dump is empty; open the editor with state=1");
    const parsed: PlanState = JSON.parse(text);
    return parsed;
  }

  async footprints(): Promise<ReadonlyArray<PlanFootprint>> {
    return (await this.planState()).placements;
  }

  async tableTopY(): Promise<number> {
    return (await this.planState()).tableTopY;
  }

  async plans(): Promise<ReadonlyArray<PlanRegion>> {
    return (await this.planState()).plans;
  }

  async planRows(): Promise<ReadonlyArray<PlanRow>> {
    const [check] = (await this.planState()).checks;
    return (check?.issues ?? []).map(({ rule, severity, message }) => ({
      rule,
      severity,
      message,
    }));
  }

  async showPlanIssue(rule: string, text: string | RegExp): Promise<void> {
    await this.page
      .locator(`.layout-checks .plan-checks > li[data-check="${rule}"] .plan-issue`)
      .filter({ hasText: text })
      .click();
    await this.settle();
    await this.viewAtRest();
  }

  async addVenueItem(list: VenueList, rect: Partial<PlanRect>, choice?: string): Promise<void> {
    const items = this.page.locator(`[data-venue="${list}"]`);
    const added = await items.count();
    await this.page.locator(`[data-action="add-${list}"]`).click();
    await expect(items).toHaveCount(added + 1);
    await this.editVenueItem(list, added, rect, choice);
  }

  async editVenueItem(
    list: VenueList,
    index: number,
    rect: Partial<PlanRect>,
    choice?: string,
  ): Promise<void> {
    const item = this.page.locator(`[data-venue="${list}"]`).nth(index);
    if (choice !== undefined) await item.locator("select").selectOption(choice);
    for (const [key, value] of Object.entries(rect)) {
      const field = item.locator(`input[name$="-${key}"]`);
      await field.fill(String(value));
      await field.press("Enter");
    }
  }

  async drawAisles(aisles: ReadonlyArray<readonly [LatticePoint, LatticePoint]>): Promise<void> {
    const toggle = this.page.locator('[data-action="draw-aisles"]');
    await toggle.click();
    await expect(toggle).toHaveText("Done drawing aisles");
    for (const [from, to] of aisles) await this.dragFrom(from, to);
    await toggle.click();
    await expect(toggle).toHaveText("Draw aisles");
  }

  async drawTable(from: LatticePoint, to: LatticePoint): Promise<void> {
    await this.escape();
    await this.press("b");
    await this.dragFrom(from, to);
    await this.press("b");
  }

  async counter(
    name:
      | "refused"
      | "road-joined"
      | "road-open"
      | "road-flush"
      | "road-mismatch"
      | "module-joined"
      | "module-open"
      | "module-mismatch",
  ): Promise<number> {
    await this.layoutIdle();
    return Number(await this.root.getAttribute(`data-${name}`));
  }
}

export function routeMiddle(route: TrackRoute): LatticePoint {
  return {
    x: Math.round((route.from.xLdu + route.to.xLdu) / 2 / STUD) * STUD,
    z: Math.round((route.from.zLdu + route.to.zLdu) / 2 / STUD) * STUD,
  };
}

const TRACK_HEADINGS = 16;

export function isCurve(route: TrackRoute): boolean {
  return (
    (route.to.heading - route.from.heading + TRACK_HEADINGS) % TRACK_HEADINGS !== TRACK_HEADINGS / 2
  );
}

export function curveFarthestFrom(
  routes: ReadonlyArray<TrackRoute>,
  taken: ReadonlyArray<LatticePoint>,
): LatticePoint {
  const clearance = (point: LatticePoint) =>
    Math.min(...taken.map((other) => Math.hypot(point.x - other.x, point.z - other.z)));
  const farthest = routes
    .filter(isCurve)
    .map(routeMiddle)
    .toSorted((a, b) => clearance(b) - clearance(a))[0];
  if (!farthest) throw new Error("the track has no curve");
  return farthest;
}

export function nearestLattice(end: TrackEnd): LatticePoint {
  return {
    x: Math.round(end.xLdu / STUD) * STUD,
    z: Math.round(end.zLdu / STUD) * STUD,
  };
}
