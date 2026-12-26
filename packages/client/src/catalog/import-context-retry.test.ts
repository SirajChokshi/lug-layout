import { ASSET_FETCHER, PART_BUNDLE_LOADER, type IAssetFetcher } from "@brr/catalog";
import { Container } from "inversify";
import { expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { builtBundleFetcher } from "../edit/fixture-model.test-support.ts";

const LOD = "standard";

class OnceFailingFetcher implements IAssetFetcher {
  readonly requested = new Set<string>();
  private readonly files = builtBundleFetcher();

  constructor(private failing: string | null) {}

  async bytes(path: string): Promise<ArrayBuffer> {
    this.request(path);
    return this.files.bytes(path);
  }

  async text(path: string): Promise<string> {
    this.request(path);
    return this.files.text(path);
  }

  private request(path: string): void {
    this.requested.add(path);
    if (path !== this.failing) return;
    this.failing = null;
    throw new TypeError(`Failed to fetch ${path}`);
  }
}

function loaderOver(fetcher: IAssetFetcher) {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  container.rebind(ASSET_FETCHER).toConstantValue(fetcher);
  return container.get(PART_BUNDLE_LOADER);
}

it("asks again for each file a model import needs from the bundle after its download failed", async () => {
  const working = new OnceFailingFetcher(null);
  await loaderOver(working).importContext(LOD);
  const files = [...working.requested];
  const afterAFailure = await Promise.all(
    files.map(async (file) => {
      const loader = loaderOver(new OnceFailingFetcher(file));
      const attempt = () =>
        loader.importContext(LOD).then(
          () => "read",
          () => "failed",
        );
      return `${file}: ${await attempt()}, then ${await attempt()}`;
    }),
  );

  expect(files.some((file) => file.includes("flexible-donors"))).toBe(true);
  expect(afterAFailure).toEqual(files.map((file) => `${file}: failed, then read`));
}, 60_000);
