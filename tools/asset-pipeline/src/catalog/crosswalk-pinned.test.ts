import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import type { InputLock } from "../fetch-ldraw.ts";
import { deriveCrosswalk, LDRAW_NAMESPACE } from "./crosswalk.ts";
import { readCrosswalkInputs } from "./inputs.ts";

const LOCK = new URL("../../ldraw.lock.json", import.meta.url);
const CATALOG_ROOT = fileURLToPath(new URL("../../../../.cache/catalog/", import.meta.url));
const PINNED_LIBRARY = fileURLToPath(new URL("../../../../.cache/ldraw/", import.meta.url));
const BRICKLINK_STICKER_SHEET = /stk\d+[a-z]?$/u;
const STICKERS_ONLY_BRICKLINK_SELLS = 30;

it("marks every LDraw sticker in the pinned library that BrickLink sells on a sheet and Rebrickable has no id for as naming its whole sheet", async () => {
  const lock = JSON.parse(await readFile(LOCK, "utf8")) as InputLock;
  if (lock.catalog === undefined) throw new Error("ldraw.lock.json pins no catalog sources");
  const inputs = await readCrosswalkInputs(lock.catalog, CATALOG_ROOT, lock.source, PINNED_LIBRARY);
  const { parts } = deriveCrosswalk(inputs, {});

  const onBrickLinkSheets = [...inputs.stickers].flatMap((id) => {
    const part = parts[`${LDRAW_NAMESPACE}${id}`];
    const sheet = part?.bricklink;
    return part?.rebrickable === null && sheet && BRICKLINK_STICKER_SHEET.test(sheet)
      ? [{ id, marked: part.stickerSheet === true }]
      : [];
  });

  expect({
    stickers: onBrickLinkSheets.length,
    unmarked: onBrickLinkSheets.filter(({ marked }) => !marked).map(({ id }) => id),
  }).toEqual({ stickers: STICKERS_ONLY_BRICKLINK_SELLS, unmarked: [] });
}, 120_000);
