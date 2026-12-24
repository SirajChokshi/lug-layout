import type { LibraryBakePart } from "@brr/schema/bundle";
import { expect, it, vi } from "vitest";
import type { ModelRead } from "./brick-compiler.ts";
import type { IPartRecords } from "./library-bake-store.ts";
import type { PartConnectorSource } from "./model-import.ts";
import { RecordPrefetch, type PrefetchJob } from "./record-prefetch.ts";

const JOB = {
  lod: "standard",
  source: { repo: "owner/parts", commit: "c0ffee", root: "" },
  studPrimitives: [],
  unofficialAllowlist: [],
  primitives: null,
  bundlePartIds: ["ldraw:bundled"],
} as unknown as PrefetchJob;

function pinned(id: string): LibraryBakePart {
  const stem = id.slice("ldraw:".length);
  return { record: `${stem}.bin`, glb: `${stem}.glb` };
}

class Asked implements PartConnectorSource {
  readonly files: string[] = [];
  readonly connectors: string[] = [];
  readonly records = {
    lookup: async (ids: ReadonlyArray<string>) =>
      new Map(ids.filter((id) => id !== "ldraw:unpinned").map((id) => [id, pinned(id)])),
    bytes: async (file: string) => {
      this.files.push(file);
      if (file === "broken.glb") throw new Error("offline");
      return new Uint8Array();
    },
  } as unknown as IPartRecords;

  async read(partId: string) {
    this.connectors.push(partId);
    return { kind: "unlisted" } as const;
  }
}

const compiler = {
  readModel: (text: string) =>
    ({
      parts: text.split(" "),
      inlineParts: [{ inline: "inline.dat", official: "official.dat" }],
    }) as unknown as ModelRead,
};

it("asks once for the records an import of each model reads, in the models' order, whatever fails", async () => {
  const asked = new Asked();
  const prefetch = new RecordPrefetch(compiler, asked.records, asked, JOB, async () => undefined);

  await prefetch.models(["bundled.dat broken.dat", "broken.dat inline.dat unpinned.dat"]);
  await vi.waitFor(() => expect(asked.connectors).toHaveLength(4));

  expect({ files: asked.files, connectors: asked.connectors }).toEqual({
    files: ["bundled.bin", "broken.glb", "broken.bin", "official.glb", "official.bin"],
    connectors: ["ldraw:bundled", "ldraw:broken", "ldraw:official", "ldraw:unpinned"],
  });
});
