import { INDEXED_DB } from "@brr/storage";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, expect, it, vi } from "vitest";
import { spokenText } from "../outcomes/outcome-text.ts";
import { OUTCOMES } from "../tokens.ts";
import { BASEPLATE_LDU, placeAt, startAimedEditor } from "./aimed-editor.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";

const BASEPLATE = "ldraw:3811@2";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("says a version is saved, what comparing with it finds as it starts and that comparing stopped, and leaves the edits between to speak for themselves", async () => {
  const { container, editor, backend } = await startAimedEditor((bound) => {
    bound.rebind(INDEXED_DB).toConstantValue(new IDBFactory());
  });
  const outcomes = container.get(OUTCOMES);
  const placeBaseplate = async (across: number) => {
    await placeAt(editor, backend, BASEPLATE, across * BASEPLATE_LDU, 0);
    await chosen(editor, null);
  };
  const counted = (added: number) => vi.waitFor(() => expect(editor.comparison?.added).toBe(added));
  const said = () => {
    const latest = outcomes.latestOn("canvas");
    return latest && spokenText(latest.text);
  };

  await placeBaseplate(0);
  await editor.saveVersion("Saturday");
  const onSave = said();
  await placeBaseplate(1);
  await editor.compareWithVersion(editor.versions[0]?.version ?? null);
  await counted(1);
  const onCompare = said();
  await placeBaseplate(2);
  await counted(2);
  const onEdit = said();
  await editor.compareWithVersion(null);

  expect({ onSave, onCompare, onEdit, onStop: said() }).toEqual({
    onSave: 'Saved version "Saturday"',
    onCompare: 'Comparing with "Saturday": 1 added, 0 removed, 0 moved',
    onEdit: "Placed 3811 Baseplate 32 × 32, Green",
    onStop: 'Stopped comparing with "Saturday"',
  });
}, 60_000);
