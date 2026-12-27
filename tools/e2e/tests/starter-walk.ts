import { decode, decodedOrThrow } from "@brr/schema/decode";
import { STARTER_SHELF_FILE, StarterShelfV1, starterFilePath } from "@brr/schema/starters";
import { MANIFEST_FILE, decodeWorldManifest } from "@brr/schema/world";
import { expect, type BrowserContext, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import {
  chooseFromFileMenu,
  chooseShellMode,
  editStateText,
  layoutIdle,
  serveLdrawLibrary,
} from "./editor-page.ts";

const STARTERS = new URL("../../../apps/web/starters/", import.meta.url);
export const STARTER_VIEWPORT = { width: 1024, height: 768 } as const;
const READY_TIMEOUT_MS = 150_000;
const OPEN_TIMEOUT_MS = 120_000;
const THROTTLE_PRESSES = 3;

interface StarterContents {
  readonly name: string;
  readonly placements: number;
  readonly track: number;
  readonly trainsOnRails: number;
}

interface ShippedStarter extends StarterContents {
  readonly id: string;
}

interface PlayOffer {
  readonly ran: boolean;
  readonly reason: string;
}

async function starterJson(path: string): Promise<unknown> {
  return JSON.parse(await readFile(new URL(path, STARTERS), "utf8"));
}

async function shippedStarters(): Promise<ReadonlyArray<ShippedStarter>> {
  const shelf = decodedOrThrow(
    decode(StarterShelfV1, await starterJson(STARTER_SHELF_FILE), STARTER_SHELF_FILE),
    "the starter shelf is invalid",
  );
  return Promise.all(
    shelf.starters.map(async ({ world }) => {
      const path = starterFilePath(world, MANIFEST_FILE);
      const manifest = decodedOrThrow(
        decodeWorldManifest(await starterJson(path), path),
        "a starter manifest is invalid",
      );
      return {
        id: world,
        name: manifest.name,
        placements: manifest.placements,
        track: manifest.track,
        trainsOnRails: manifest.consists?.length ?? 0,
      };
    }),
  );
}

export async function showStarters(page: Page): Promise<void> {
  await chooseFromFileMenu(page, "show-starters");
}

async function openedWorld(page: Page): Promise<StarterContents> {
  await layoutIdle(page);
  const state: { world: { placements: { refId: ReadonlyArray<number> } } } = JSON.parse(
    await editStateText(page),
  );
  const trackPanel = page.locator("section.track-panel");
  return {
    name: (await page.locator(".world-title-name").textContent()) ?? "",
    placements: state.world.placements.refId.length,
    track:
      (await trackPanel.count()) === 0
        ? 0
        : Number(await trackPanel.getAttribute("data-track-pieces")),
    trainsOnRails: Number(await page.locator("section.play-panel").getAttribute("data-trains")),
  };
}

async function restingView(page: Page): Promise<string> {
  let view = "";
  await expect
    .poll(
      async () => {
        const before = view;
        view = await page.evaluate(
          () =>
            new Promise<string>((resolve) => {
              requestAnimationFrame(() =>
                requestAnimationFrame(() =>
                  resolve(document.getElementById("camera-state")?.textContent ?? ""),
                ),
              );
            }),
        );
        return before !== "" && view === before;
      },
      { message: "the camera's view holds still across consecutive frames" },
    )
    .toBe(true);
  return view;
}

async function framedAsFitAll(page: Page): Promise<boolean> {
  const opened = await restingView(page);
  await page.locator('[data-action="fit-all"]').click();
  return (await restingView(page)) === opened;
}

async function runATrain(page: Page): Promise<PlayOffer> {
  const panel = page.locator("section.play-panel");
  await expect(panel).toHaveAttribute("data-play-status", /^(?:running|empty)$/u);
  if ((await panel.getAttribute("data-play-status")) === "empty") {
    return { ran: false, reason: (await panel.locator(".play-empty").textContent()) ?? "" };
  }
  await expect(panel).toHaveAttribute("data-speed", "0.0");
  for (let press = 0; press < THROTTLE_PRESSES; press++) await page.keyboard.press("]");
  await expect.poll(async () => Number(await panel.getAttribute("data-speed"))).toBeGreaterThan(0);
  await panel.locator('[data-action="stop-play"]').click();
  return { ran: true, reason: "" };
}

export async function walkEveryStarter(
  page: Page,
  library: (context: BrowserContext) => Promise<unknown> = serveLdrawLibrary,
): Promise<void> {
  const shipped = await shippedStarters();
  await library(page.context());
  await page.goto("/?api=webgl2&state=1&dev=1");
  await expect(page.locator(".editor")).toHaveAttribute("data-status", "ready", {
    timeout: READY_TIMEOUT_MS,
  });
  const welcome = page.locator(".welcome");
  await expect(welcome).toHaveAttribute("data-shelf", "ready");
  const card = await welcome.boundingBox();
  const offered = await welcome
    .locator("[data-starter]")
    .evaluateAll((buttons) => buttons.map((button) => button.getAttribute("data-starter")));
  const pictures = await welcome.locator("[data-starter]").evaluateAll(async (buttons) =>
    Promise.all(
      buttons.map(async (button) => {
        const picture = button.querySelector<HTMLImageElement>("img.starter-picture");
        if (picture === null) return null;
        await picture.decode().catch(() => undefined);
        return { width: picture.naturalWidth, height: picture.naturalHeight };
      }),
    ),
  );
  const opened: StarterContents[] = [];
  const framing: { readonly starter: string; readonly framedAsFitAll: boolean }[] = [];
  const play: PlayOffer[] = [];
  for (const starter of shipped) {
    if ((await welcome.count()) === 0) await showStarters(page);
    await library(page.context());
    await welcome.locator(`[data-starter="${starter.id}"]`).click();
    const worldName = page.locator(".world-title-name");
    const refusal = welcome.locator(".error");
    await expect(worldName.filter({ hasText: starter.name }).or(refusal).first()).toBeVisible({
      timeout: OPEN_TIMEOUT_MS,
    });
    expect(await refusal.allTextContents(), `opening ${starter.id}`).toEqual([]);
    await expect(worldName).toHaveText(starter.name);
    await expect(welcome).toHaveCount(0, { timeout: OPEN_TIMEOUT_MS });
    const world = await openedWorld(page);
    process.stdout.write(`opened starter ${starter.id}: ${JSON.stringify(world)}\n`);
    opened.push(world);
    framing.push({ starter: starter.id, framedAsFitAll: await framedAsFitAll(page) });
    await chooseShellMode(page, "play");
    play.push(await runATrain(page));
    await chooseShellMode(page, "build");
  }

  const cardOnScreen =
    card !== null &&
    card.x >= 0 &&
    card.y >= 0 &&
    card.x + card.width <= STARTER_VIEWPORT.width &&
    card.y + card.height <= STARTER_VIEWPORT.height;
  expect(cardOnScreen, `the welcome card's box ${JSON.stringify(card)}`).toBe(true);
  expect(offered).toEqual(shipped.map((starter) => starter.id));
  expect(pictures).toEqual(shipped.map(() => ({ width: 640, height: 400 })));
  expect(opened).toEqual(
    shipped.map(({ name, placements, track, trainsOnRails }) => ({
      name,
      placements,
      track,
      trainsOnRails,
    })),
  );
  expect(framing).toEqual(shipped.map(({ id }) => ({ starter: id, framedAsFitAll: true })));
  expect(play.filter((offer) => !offer.ran && offer.reason === "")).toEqual([]);
  expect(play.some((offer) => offer.ran)).toBe(true);
  await expect(page.locator(".editor .error")).toHaveCount(0);
}
