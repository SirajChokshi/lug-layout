import type { LibraryBakePart } from "@brr/schema/bundle";
import { expect, it, vi } from "vitest";
import type { ModelRead } from "./brick-compiler.ts";
import type { IPartRecords } from "./library-bake-store.ts";
import type { PartConnectorSource } from "./model-import.ts";
import { RecordPrefetch, type PrefetchJob } from "./record-prefetch.ts";

const JOB = {
  lod: "standard",
  source: { repo: "owner/parts", commit: "c0ffee", root: "" },
  studPrimitives: ["stud.dat"],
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
  readonly lookups: ReadonlyArray<string>[] = [];
  readonly records = {
    lookup: async (ids: ReadonlyArray<string>) => {
      this.lookups.push(ids);
      return new Map(ids.filter((id) => id !== "ldraw:unpinned").map((id) => [id, pinned(id)]));
    },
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
  bakeNeeds: ({ source }: { source: string }, { files }: { files: ReadonlyMap<string, string> }) =>
    files.has("p/stud.dat")
      ? { status: "complete" as const }
      : { status: "need" as const, paths: [`p/${source.trim().split(" ").at(-1)}`, "p/none.dat"] },
  readModel: (text: string) =>
    ({
      parts: text.split(" "),
      inlineParts: [{ inline: "inline.dat", official: "official.dat" }],
    }) as unknown as ModelRead,
};

const probed: string[] = [];
const mirror = {
  probe: async (paths: ReadonlyArray<string>) => {
    probed.push(...paths);
    return { found: new Map([["p/stud.dat", "a stud"]]), absent: ["p/none.dat"] };
  },
};

it("fetches the files every pick's studs need, before any part is picked", async () => {
  const asked = new Asked();
  await new RecordPrefetch(
    compiler,
    mirror,
    asked.records,
    asked,
    JOB,
    async () => undefined,
  ).studs();

  expect({ probed, records: asked.files }).toEqual({
    probed: ["p/stud.dat", "p/none.dat"],
    records: [],
  });
});

it("asks once for the records an import of each model reads, in the models' order and for small models together, whatever fails", async () => {
  const asked = new Asked();
  const prefetch = new RecordPrefetch(
    compiler,
    mirror,
    asked.records,
    asked,
    JOB,
    async () => undefined,
  );

  await prefetch.models(["bundled.dat broken.dat", "broken.dat inline.dat unpinned.dat"]);
  await vi.waitFor(() => expect(asked.connectors).toHaveLength(4));

  expect({ files: asked.files, connectors: asked.connectors, lookups: asked.lookups }).toEqual({
    files: ["bundled.bin", "broken.glb", "broken.bin", "official.glb", "official.bin"],
    connectors: ["ldraw:bundled", "ldraw:broken", "ldraw:official", "ldraw:unpinned"],
    lookups: [["ldraw:bundled", "ldraw:broken", "ldraw:official", "ldraw:unpinned"]],
  });
});
