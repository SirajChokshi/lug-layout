import { afterEach, expect, it, vi } from "vitest";
import { LocalStorageViewPreferencesStore } from "./view-preferences.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

function memoryStorage(initial: string | null) {
  const held = new Map<string, string>();
  if (initial !== null) held.set("brr.view", initial);
  return {
    getItem: (key: string) => held.get(key) ?? null,
    setItem: (key: string, value: string) => {
      held.set(key, value);
    },
  };
}

it("saves the display table's skirt and visibility and reads them back, keeping shadows beside them", () => {
  vi.stubGlobal("localStorage", memoryStorage(null));
  const store = new LocalStorageViewPreferencesStore();
  store.save({ shadows: true, display: { showStage: false, skirtSrgb: 0x2f6b45 } });
  expect(new LocalStorageViewPreferencesStore().load()).toEqual({
    shadows: true,
    display: { showStage: false, skirtSrgb: 0x2f6b45 },
  });
});

it.each([
  ['{"shadows":false}', null],
  [
    '{"shadows":false,"display":{"showStage":true,"skirtSrgb":null}}',
    { showStage: true, skirtSrgb: null },
  ],
  ['{"shadows":false,"display":{"showStage":"yes","skirtSrgb":null}}', null],
  ['{"shadows":false,"display":{"showStage":true,"skirtSrgb":16777216}}', null],
  ['{"shadows":false,"display":{"showStage":true,"skirtSrgb":1.5}}', null],
])("reads stored preferences %s with display %j", (stored, display) => {
  vi.stubGlobal("localStorage", memoryStorage(stored));
  expect(new LocalStorageViewPreferencesStore().load()).toEqual({ shadows: false, display });
});
