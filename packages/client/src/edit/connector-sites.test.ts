import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import {
  ConnectorTable,
  ModelConnectors,
  SnapShapes,
  UNSEATABLE_CONNECTOR_FLOATS,
  UNSEATABLE_SECTION_FLOATS,
  type KernelEncodedConnectors,
} from "@brr/domain";
import { Container } from "inversify";
import { expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { layoutKernelForTests } from "../layout/layout-module.test-support.ts";
import { ConnectorSites } from "./connector-sites.ts";
import { builtBundleFetcher } from "./fixture-model.test-support.ts";

const SECTIONS_AT = 10;
const BRICK = "ldraw:3001";
const TECHNIC_BRICK = "ldraw:3700";

function rows({ count, floats }: KernelEncodedConnectors): number[][] {
  const found: number[][] = [];
  for (let at = 0; at < floats.length;) {
    const sections = floats[at + SECTIONS_AT] ?? 0;
    const end = at + UNSEATABLE_CONNECTOR_FLOATS + sections * UNSEATABLE_SECTION_FLOATS;
    found.push([...floats.subarray(at, end)]);
    at = end;
  }
  expect(found).toHaveLength(count);
  return found;
}

it("warms the first connector of each shape, as the whole model lists it", async () => {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
  const loader = container.get(PART_BUNDLE_LOADER);
  const shapes = new SnapShapes();
  const tables = await Promise.all(
    [BRICK, TECHNIC_BRICK].map(async (part) => {
      const connectors = await loader.loadPartConnectors("standard", part);
      if (!connectors) throw new Error(`the bundle ships no connectors for ${part}`);
      return ConnectorTable.fromColumns(connectors, shapes, part);
    }),
  );
  const upright = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
  const model = ModelConnectors.fromParts(
    tables,
    {
      count: 3,
      partIndex: [0, 1, 0],
      matrices: Float64Array.from([upright, upright, upright].flat()),
    },
    { kernel: await layoutKernelForTests(), shapes },
  );
  const sites = new ConnectorSites();
  const whole = rows(sites.model(model, shapes));
  const firsts = whole.filter((row, i) => {
    const shape = row.slice(SECTIONS_AT).join();
    return whole.findIndex((other) => other.slice(SECTIONS_AT).join() === shape) === i;
  });
  const warmed = rows(sites.oneOfEachShape(model, shapes));
  expect(warmed.length).toBeLessThan(whole.length / 2);
  expect(warmed.filter((row) => !whole.some((known) => known.join() === row.join()))).toEqual([]);
  expect(firsts.filter((row) => !warmed.some((known) => known.join() === row.join()))).toEqual([]);
});
