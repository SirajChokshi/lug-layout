import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import { Container } from "inversify";
import { expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { builtBundleFetcher } from "../edit/fixture-model.test-support.ts";
import { InThreadModelImporter, servedConnectors } from "./in-thread-importer.test-support.ts";

function usersPin(name: string, part: string): string {
  return [
    "0 My Technic pin",
    `0 Name: ${name}`,
    "0 Author: lug-layout tests",
    `1 0 0 0 0 1 0 0 0 1 0 0 0 1 ${part}.dat`,
    "",
  ].join("\n");
}

it("imports a user's pin the part bundle lists with its connectors, and refuses one it doesn't list, naming the part and the file", async () => {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
  const loader = container.get(PART_BUNDLE_LOADER);
  const importer = new InThreadModelImporter(loader, servedConnectors(loader));

  const listed = await importer.importText("my-pin.ldr", usersPin("my-pin.ldr", "2780"));
  const unlisted = importer.importText(
    "my-frictionless-pin.ldr",
    usersPin("my-frictionless-pin.ldr", "3673"),
  );

  expect(listed.partIds).toEqual(["ldraw:2780"]);
  expect(listed.connectors[0]?.count).toBeGreaterThan(0);
  await expect(unlisted).rejects.toThrow(
    "my-frictionless-pin.ldr uses ldraw:3673, which the part bundle doesn't list",
  );
}, 120_000);
