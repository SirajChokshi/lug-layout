import type { EditorSnapshot } from "@brr/client";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { chooseShellMode, editStateText, openMinimap, serveLdrawLibrary } from "./editor-page.ts";

const READY_TIMEOUT_MS = 150_000;
const THROTTLE_PRESSES = 3;
const TRAIN_RUNS_MS = 2_000;
const MINIMAP_MOVES = 12;
const MINIMAP_MOVE_PX = 3;
const EDITOR_QUIET_MS = 1_000;
const ONE_CAMERA_SAVE_COMMITS = 2;

interface CommitCounter {
  commits: number;
  droppedAsSaveOnly: number;
  saveStatus: string | null;
  rest: string;
}

interface CommitCounts {
  readonly counted: number;
  readonly droppedAsSaveOnly: number;
}

function countCommits(page: Page): Promise<void> {
  return page.addInitScript(() => {
    const counter: CommitCounter = {
      commits: 0,
      droppedAsSaveOnly: 0,
      saveStatus: null,
      rest: "",
    };
    const saveAttribute = "data-save";
    const reactPanels = ".chrome, .library, .side-panel, .tool-hud, .hotbar-dock, footer";
    const restOfTheEditor = (editor: Element | null): string => {
      if (!editor) return "";
      const rootAttributes = [...editor.attributes]
        .filter((attribute) => attribute.name !== saveAttribute)
        .map((attribute) => `${attribute.name}=${attribute.value}`)
        .toSorted();
      const panels = [...editor.querySelectorAll(reactPanels)].map((panel) => {
        const copy = panel.cloneNode(true) as Element;
        for (const saveStatus of copy.querySelectorAll(`[${saveAttribute}]`)) {
          saveStatus.removeAttribute(saveAttribute);
          saveStatus.textContent = "";
        }
        return copy.outerHTML;
      });
      return [...rootAttributes, ...panels].join("\n");
    };
    Object.assign(window, {
      reactCommits: counter,
      __REACT_DEVTOOLS_GLOBAL_HOOK__: {
        isDisabled: false,
        supportsFiber: true,
        renderers: new Map(),
        inject: () => 1,
        checkDCE: () => undefined,
        onScheduleFiberRoot: () => undefined,
        onCommitFiberRoot: () => {
          const editor = document.querySelector(".editor");
          const saveStatus = editor?.getAttribute("data-save") ?? null;
          const rest = restOfTheEditor(editor);
          const saveStatusAlone = saveStatus !== counter.saveStatus && rest === counter.rest;
          if (saveStatusAlone) counter.droppedAsSaveOnly++;
          else counter.commits++;
          counter.saveStatus = saveStatus;
          counter.rest = rest;
        },
        onPostCommitFiberRoot: () => undefined,
        onCommitFiberUnmount: () => undefined,
      },
    });
  });
}

function commitCounts(page: Page): Promise<CommitCounts> {
  return page.evaluate(() => {
    const { commits, droppedAsSaveOnly } = (window as unknown as { reactCommits: CommitCounter })
      .reactCommits;
    return { counted: commits, droppedAsSaveOnly };
  });
}

async function allCommits(page: Page): Promise<number> {
  const { counted, droppedAsSaveOnly } = await commitCounts(page);
  return counted + droppedAsSaveOnly;
}

async function editorQuiet(page: Page): Promise<void> {
  await expect
    .poll(
      async () => {
        const before = await allCommits(page);
        await page.waitForTimeout(EDITOR_QUIET_MS);
        return (await allCommits(page)) === before;
      },
      { timeout: READY_TIMEOUT_MS },
    )
    .toBe(true);
}

interface ClearanceDump {
  readonly trainClearance: Pick<EditorSnapshot["trainClearance"], "state" | "checking">;
}

async function trainClearanceChecked(page: Page): Promise<boolean> {
  const { trainClearance }: ClearanceDump = JSON.parse(await editStateText(page));
  return trainClearance.state !== "building" && !trainClearance.checking;
}

async function settled(page: Page): Promise<void> {
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
}

async function restingView(page: Page, camera: Locator): Promise<string> {
  let view = "";
  await expect
    .poll(async () => {
      const before = view;
      await settled(page);
      view = (await camera.textContent()) ?? "";
      return before !== "" && view === before;
    })
    .toBe(true);
  return view;
}

async function trainLoop(page: Page): Promise<{ cab: Locator; follow: Locator; free: Locator }> {
  await serveLdrawLibrary(page.context());
  await page.goto("/?api=webgl2&state=1");
  const editor = page.locator(".editor");
  await expect(editor).toHaveAttribute("data-status", "ready", { timeout: READY_TIMEOUT_MS });
  await page.locator('.welcome [data-starter="train-loop"]').click();
  await expect(page.locator(".welcome")).toHaveCount(0, { timeout: READY_TIMEOUT_MS });
  const cab = page.locator("section.play-panel");
  return {
    cab,
    follow: cab.locator('.play-camera [data-camera="follow"]'),
    free: cab.locator('.play-camera [data-camera="free"]'),
  };
}

async function trainLoopInPlay(
  page: Page,
): Promise<{ cab: Locator; follow: Locator; free: Locator }> {
  const opened = await trainLoop(page);
  await chooseShellMode(page, "play");
  return opened;
}

async function run(cab: Locator, page: Page): Promise<void> {
  await expect(cab).toHaveAttribute("data-play-status", "running");
  for (let press = 0; press < THROTTLE_PRESSES; press++) await page.keyboard.press("]");
  await expect.poll(async () => Number(await cab.getAttribute("data-speed"))).toBeGreaterThan(0);
}

test("Fit all while a train runs leaves Follow as it was: on stays on, and off stays off with the whole layout framed as the train goes round, until pressing Follow follows again", async ({
  page,
}) => {
  const { cab, follow, free } = await trainLoopInPlay(page);
  await run(cab, page);
  await expect(follow).toHaveAttribute("aria-pressed", "true");
  const camera = page.locator("#camera-state");
  const fitAll = page.locator('[data-action="fit-all"]');

  await fitAll.click();
  await settled(page);
  await expect(follow).toHaveAttribute("aria-pressed", "true");
  await free.click();
  await fitAll.click();
  const framed = await restingView(page, camera);
  await page.waitForTimeout(TRAIN_RUNS_MS);
  const later = await restingView(page, camera);
  await expect(follow).toHaveAttribute("aria-pressed", "false");
  await follow.click();
  await expect.poll(async () => camera.textContent()).not.toBe(later);

  expect(later).toBe(framed);
  await expect(cab).toHaveAttribute("data-play-status", "running");
});

test("Fit all before Run leaves Follow on, so Run follows the train away from the framed view", async ({
  page,
}) => {
  const { cab, follow } = await trainLoopInPlay(page);
  const camera = page.locator("#camera-state");

  await page.locator('[data-action="fit-all"]').click();
  const framed = await restingView(page, camera);
  await run(cab, page);

  await expect.poll(async () => camera.textContent()).not.toBe(framed);
  await expect(follow).toHaveAttribute("aria-pressed", "true");
});

test("a minimap drag stops following when it's pressed, then pans the view with every move without re-rendering the editor, and Play opened after it doesn't follow", async ({
  page,
}) => {
  await countCommits(page);
  const { cab, follow } = await trainLoop(page);
  const editor = page.locator(".editor");
  const camera = page.locator("#camera-state");
  const minimap = page.locator(".minimap canvas");
  await expect(cab).toHaveAttribute("data-play-status", "idle");
  await expect(editor).toHaveAttribute("data-meshes", "settled", { timeout: READY_TIMEOUT_MS });
  await expect(editor).not.toHaveAttribute("data-far-tier", "loading");
  await expect(page.locator(".toasts .toast")).toHaveCount(0, { timeout: READY_TIMEOUT_MS });
  await expect.poll(() => trainClearanceChecked(page), { timeout: READY_TIMEOUT_MS }).toBe(true);
  await openMinimap(page);
  const box = await minimap.boundingBox();
  if (!box) throw new Error("the minimap is not laid out");
  const from = { x: box.x + box.width / 3, y: box.y + box.height / 2 };

  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await restingView(page, camera);
  await editorQuiet(page);
  const pressed = { view: await camera.textContent(), commits: await commitCounts(page) };
  await page.mouse.move(from.x + MINIMAP_MOVES * MINIMAP_MOVE_PX, from.y, {
    steps: MINIMAP_MOVES,
  });
  await settled(page);
  const dragged = { view: await camera.textContent(), commits: await commitCounts(page) };
  await page.mouse.up();
  await chooseShellMode(page, "play");
  await run(cab, page);

  expect(pressed.commits.counted).toBeGreaterThan(0);
  expect(dragged.view).not.toBe(pressed.view);
  expect
    .soft(dragged.commits.counted - pressed.commits.counted, "commits across the moves")
    .toBe(0);
  expect
    .soft(
      dragged.commits.droppedAsSaveOnly - pressed.commits.droppedAsSaveOnly,
      "commits left out as changing only the save status, at most one camera save's",
    )
    .toBeLessThanOrEqual(ONE_CAMERA_SAVE_COMMITS);
  await expect(follow).toHaveAttribute("aria-pressed", "false");
});

test("a minimap drag keeps panning the view after the layout under it changes", async ({
  page,
}) => {
  await trainLoop(page);
  const camera = page.locator("#camera-state");
  const minimap = page.locator(".minimap canvas");
  const placed = page.locator(".minimap .minimap-legend");
  await expect(page.locator(".editor")).toHaveAttribute("data-meshes", "settled", {
    timeout: READY_TIMEOUT_MS,
  });
  await page.getByRole("group", { name: "Pick" }).getByRole("button", { name: "Models" }).click();
  await openMinimap(page);
  const box = await minimap.boundingBox();
  if (!box) throw new Error("the minimap is not laid out");
  const from = { x: box.x + box.width / 3, y: box.y + box.height / 2 };

  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  const pressed = await restingView(page, camera);
  const placedBefore = (await placed.textContent()) ?? "";
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.press("Delete");
  await expect(placed).not.toHaveText(placedBefore);
  await page.mouse.move(from.x + MINIMAP_MOVES * MINIMAP_MOVE_PX, from.y, {
    steps: MINIMAP_MOVES,
  });
  const dragged = await restingView(page, camera);
  await page.mouse.up();

  expect(dragged).not.toBe(pressed);
});
