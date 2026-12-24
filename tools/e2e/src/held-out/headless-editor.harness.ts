import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { openBundle } from "./bundle.ts";
import { startHeadlessEditor } from "./headless-editor.ts";
import { cachingFetch } from "./import-path.ts";
import { BUNDLE_ROOT, CACHE_ROOT, LIBRARY_CONNECTORS_ROOT, RECORDS_ROOT } from "./harness-setup.ts";

const LAYOUT_COMPILE_HELD_MS = 2_000;
const TEST_TIMEOUT_MS = 120_000;

afterEach(() => {
  vi.restoreAllMocks();
});

it(
  "waits for a layout module still compiling when the headless editor's start resolves, then finds it loaded",
  async () => {
    const bundle = await openBundle(BUNDLE_ROOT, RECORDS_ROOT, LIBRARY_CONNECTORS_ROOT);
    const compile = WebAssembly.compile.bind(WebAssembly);
    const held = { released: false };
    vi.spyOn(WebAssembly, "compile").mockImplementationOnce(async (bytes) => {
      await new Promise((resolve) => setTimeout(resolve, LAYOUT_COMPILE_HELD_MS));
      held.released = true;
      return compile(bytes);
    });

    const { editor } = await startHeadlessEditor(
      BUNDLE_ROOT,
      bundle,
      cachingFetch(join(CACHE_ROOT, "ldraw")),
    );

    expect({ released: held.released, layout: editor.snapshot().engine.layout.state }).toEqual({
      released: true,
      layout: "loaded",
    });
  },
  TEST_TIMEOUT_MS,
);
