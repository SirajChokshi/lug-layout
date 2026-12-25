import { afterEach, expect, it, vi } from "vitest";
import { Container } from "inversify";
import { mainThreadModules } from "../client.module.ts";
import { EDITOR_CAMERA, VIEW_PREFERENCES_STORE } from "../tokens.ts";
import { LocalStorageViewPreferencesStore } from "./view-preferences.ts";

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

afterEach(() => vi.unstubAllGlobals());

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
  ['{"shadows":true}', { shadows: true, scroll: null }],
  ['{"shadows":1,"scroll":"spin"}', { shadows: null, scroll: null }],
  ['"pan"', { shadows: null, scroll: null }],
  ["{", { shadows: null, scroll: null }],
])("reads %s, saved earlier or damaged, as %o", (stored, preferences) => {
  keepsStorage(stored);
  expect(new LocalStorageViewPreferencesStore().load()).toEqual(preferences);
});
