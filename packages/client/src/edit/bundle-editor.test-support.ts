import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import { SCENE_BACKEND } from "@brr/render";
import { Container } from "inversify";
import { vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import {
  InThreadModelImporter,
  servedConnectors,
} from "../import/in-thread-importer.test-support.ts";
import { layoutEngine } from "../layout/layout-module.test-support.ts";
import { RecordingBackend } from "../plan/plan-sync.test-support.ts";
import { EDITOR, MODEL_IMPORTER } from "../tokens.ts";
import { NO_LOOK } from "./aimed-backend.test-support.ts";
import { builtBundleFetcher } from "./fixture-model.test-support.ts";

export async function startBundleEditor({ connectors }: { readonly connectors: boolean }) {
  vi.stubGlobal("requestAnimationFrame", () => 0);
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      engine: await layoutEngine(),
    }),
  );
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
  container.rebind(SCENE_BACKEND).toConstantValue(new RecordingBackend());
  const loader = container.get(PART_BUNDLE_LOADER);
  container
    .rebind(MODEL_IMPORTER)
    .toConstantValue(
      connectors
        ? new InThreadModelImporter(loader, servedConnectors(loader))
        : new InThreadModelImporter(loader),
    );
  const editor = container.get(EDITOR);
  const canvas = {
    clientWidth: 640,
    clientHeight: 480,
    dataset: {},
  } as unknown as HTMLCanvasElement;
  await editor.start(canvas, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
  return { container, editor };
}
