import { EDITOR_LOD } from "@brr/client/startup-shell";
import { BundleIndex } from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { expect, test } from "@playwright/test";
import { EditorPage } from "./editor-page.ts";

const EDITOR_MANIFEST = new RegExp(`/${EDITOR_LOD}/manifest(?:\\.[0-9a-f]{16})?\\.json$`, "u");

test("every model the app's own bundle ships is picked from the library and held, none refused as unloadable", async ({
  page,
}) => {
  const manifestResponse = page.waitForResponse((response) =>
    EDITOR_MANIFEST.test(new URL(response.url()).pathname),
  );
  const editor = await EditorPage.open(page);
  const manifest = decodedOrThrow(
    decode(BundleIndex, await (await manifestResponse).json()),
    "the editor's bundle manifest",
  );
  const items = manifest.models
    .filter((model) => model.lattice !== null)
    .map((model) => `${model.origin}:${model.name}`);
  expect(items.length).toBeGreaterThan(0);

  const refused: string[] = [];
  for (const item of items) {
    const refusal = await editor.holdModel(item);
    process.stdout.write(`${refusal === null ? "held" : "refused"} ${item}\n`);
    if (refusal !== null) refused.push(refusal);
  }

  expect(refused).toEqual([]);
});
