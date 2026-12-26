import { afterEach, expect, it, vi } from "vitest";
import { Container } from "inversify";
import { mainThreadModules } from "../client.module.ts";
import { EDITOR_CAMERA, VIEW_PREFERENCES_STORE } from "../tokens.ts";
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
    scroll: null,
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
  expect(new LocalStorageViewPreferencesStore().load()).toEqual({
    shadows: false,
    display,
    scroll: null,
  });
});

function keepsStorage(initial: string | null): void {
  let kept = initial;
  vi.stubGlobal("localStorage", {
    getItem: () => kept,
    setItem: (_key: string, value: string) => {
      kept = value;
    },
  });
}

function openedApp(): Container {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  return container;
}

it("keeps what scrolling does and the shadows choice for the next visit, neither overwriting the other", () => {
  keepsStorage(null);
  const first = openedApp();
  const fresh = first.get(EDITOR_CAMERA).snapshot().scroll;
  first.get(EDITOR_CAMERA).setScroll("pan");
  first.get(VIEW_PREFERENCES_STORE).save({ shadows: false });
  first.get(EDITOR_CAMERA).setScroll("zoom");
  const next = openedApp();

  expect({
    fresh,
    scroll: next.get(EDITOR_CAMERA).snapshot().scroll,
    shadows: next.get(VIEW_PREFERENCES_STORE).load().shadows,
  }).toEqual({ fresh: "auto", scroll: "zoom", shadows: false });
});

it.each([
  ['{"shadows":true}', { shadows: true, display: null, scroll: null }],
  ['{"shadows":1,"scroll":"spin"}', { shadows: null, display: null, scroll: null }],
  ['"pan"', { shadows: null, display: null, scroll: null }],
  ["{", { shadows: null, display: null, scroll: null }],
])("reads %s, saved earlier or damaged, as %o", (stored, preferences) => {
  keepsStorage(stored);
  expect(new LocalStorageViewPreferencesStore().load()).toEqual(preferences);
});
