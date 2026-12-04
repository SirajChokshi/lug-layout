import { ASSET_FETCHER, PART_BUNDLE_LOADER, type IPartBundleLoader } from "@brr/catalog";
import type { PartConnectorSource } from "@brr/import";
import { Container } from "inversify";
import { beforeAll, expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { builtBundleFetcher } from "../edit/fixture-model.test-support.ts";
import { InThreadModelImporter, servedConnectors } from "./in-thread-importer.test-support.ts";

const STALE_RECORD = "computed from another LDraw library";
const refusing: PartConnectorSource = {
  read: async () => ({ kind: "refused", reason: STALE_RECORD }),
};

let loader: IPartBundleLoader;

beforeAll(() => {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
  loader = container.get(PART_BUNDLE_LOADER);
});

function usersFile(name: string, part: string): string {
  return [
    `0 ${name}`,
    `0 Name: ${name}`,
    "0 Author: lug-layout tests",
    `1 0 0 0 0 1 0 0 0 1 0 0 0 1 ${part}.dat`,
    "",
  ].join("\n");
}

it("imports a user's file of parts the bundle lists with their connectors, parts a test declares outside the bundle without any, served whether the pinned test library holds them or not, and a file naming a custom part it doesn't carry", async () => {
  const importer = new InThreadModelImporter(loader, servedConnectors(loader));
  const declaring = importer.declaringOutsideParts([
    { file: "my-frictionless-pin.ldr", part: "ldraw:3673" },
    { file: "my-panel.ldr", part: "ldraw:30007" },
  ]);

  const listed = await importer.importText("my-pin.ldr", usersFile("my-pin.ldr", "2780"));
  const declared = await Promise.all([
    declaring.importText("my-frictionless-pin.ldr", usersFile("my-frictionless-pin.ldr", "3673")),
    declaring.importText("my-panel.ldr", usersFile("my-panel.ldr", "30007")),
  ]);
  const missingCustom = await importer.importText(
    "my-signal-box.ldr",
    usersFile("my-signal-box.ldr", "my-own-window"),
  );

  expect(listed.partIds).toEqual(["ldraw:2780"]);
  expect(listed.connectors[0]?.count).toBeGreaterThan(0);
  expect(
    declared.map(({ partIds, connectors, report }) => ({
      parts: partIds,
      connectors,
      resolved: report.parts.map((part) => part.kind),
    })),
  ).toEqual([
    { parts: ["ldraw:3673"], connectors: [null], resolved: ["compiled"] },
    { parts: ["ldraw:30007"], connectors: [null], resolved: ["compiled"] },
  ]);
  expect(missingCustom.report.parts.map((part) => part.kind)).toEqual(["notInLibrary"]);
}, 120_000);

it.each([
  {
    using: "a part the bundle doesn't list",
    file: "my-frictionless-pin.ldr",
    part: "3673",
    connectors: (bundle: IPartBundleLoader) => servedConnectors(bundle),
    named: "my-frictionless-pin.ldr uses ldraw:3673, which the part bundle doesn't list",
  },
  {
    using: "a part whose connector record is refused",
    file: "my-pin.ldr",
    part: "2780",
    connectors: () => refusing,
    named: `my-pin.ldr uses ldraw:2780, whose connector record was refused: ${STALE_RECORD}`,
  },
  {
    using: "a part the app's library serves but the pinned test library leaves out",
    file: "my-baseplate.ldr",
    part: "79759",
    connectors: (bundle: IPartBundleLoader) => servedConnectors(bundle),
    named:
      "my-baseplate.ldr uses ldraw:79759, which the app's library serves but the pinned test library leaves out",
  },
])(
  "refuses a user's file using $using, naming the file and the part",
  async (refused) => {
    const importer = new InThreadModelImporter(loader, refused.connectors(loader));

    await expect(
      importer.importText(refused.file, usersFile(refused.file, refused.part)),
    ).rejects.toThrow(refused.named);
  },
  120_000,
);
