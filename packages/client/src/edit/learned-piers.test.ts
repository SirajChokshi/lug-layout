import { ASSET_FETCHER, PART_BUNDLE_LOADER, type IAssetFetcher } from "@brr/catalog";
import { Container } from "inversify";
import { expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { builtBundleFetcher } from "./fixture-model.test-support.ts";
import { NO_LEARNED_PIERS, PierKitBook } from "./learned-piers.ts";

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

function bookOver(fetcher: IAssetFetcher) {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  container.rebind(ASSET_FETCHER).toConstantValue(fetcher);
  return new PierKitBook(
    container.get(PART_BUNDLE_LOADER),
    () => ({ ...NO_LEARNED_PIERS, version: 1 }),
    ({ courses }) => courses.length,
    () => undefined,
  );
}

it("builds pier kits the next time they are asked for after the download of any file they need has failed once", async () => {
  const working = new OnceFailingFetcher(null);
  const courses = await bookOver(working).ready();
  const files = [...working.requested];
  const afterAFailure = await Promise.all(
    files.map(async (file) => {
      const book = bookOver(new OnceFailingFetcher(file));
      const attempt = () =>
        book.ready().then(
          (built) => `${built} courses`,
          () => "failed",
        );
      return `${file}: ${await attempt()}, then ${await attempt()}`;
    }),
  );

  expect(courses).toBeGreaterThan(0);
  expect(files.length).toBeGreaterThan(1);
  expect(afterAFailure).toEqual(files.map((file) => `${file}: failed, then ${courses} courses`));
}, 60_000);
