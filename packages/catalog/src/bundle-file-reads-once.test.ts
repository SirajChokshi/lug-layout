import { encodeCatalogPack } from "@brr/schema/bundle";
import * as v from "valibot";
import { expect, it } from "vitest";
import { BundleFileReadsOnce } from "./bundle-file-reads-once.test-support.ts";
import { EACH_BUNDLE_FILE_READ_AFRESH, type BundleFileReads } from "./bundle-file-reads.ts";

const Stud = v.object({ part: v.string(), studs: v.array(v.number()), extra: v.unknown() });
const Named = v.object({ part: v.string() });

function counted(): {
  readonly afresh: BundleFileReads;
  readonly calls: { parsed: number; decoded: number; unpacked: number };
} {
  const calls = { parsed: 0, decoded: 0, unpacked: 0 };
  const afresh: BundleFileReads = {
    parsed: (text) => {
      calls.parsed += 1;
      return EACH_BUNDLE_FILE_READ_AFRESH.parsed(text);
    },
    decoded: (schema, value, path) => {
      calls.decoded += 1;
      return EACH_BUNDLE_FILE_READ_AFRESH.decoded(schema, value, path);
    },
    unpacked: (packed, path) => {
      calls.unpacked += 1;
      return EACH_BUNDLE_FILE_READ_AFRESH.unpacked(packed, path);
    },
  };
  return { afresh, calls };
}

async function gzipped(bytes: Uint8Array<ArrayBuffer>): Promise<ArrayBuffer> {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Response(stream).arrayBuffer();
}

it("parses and checks one text once for every reader, hands out the same data with every record in it frozen, and reads another text or another schema afresh", () => {
  const { afresh, calls } = counted();
  const reads = new BundleFileReadsOnce(afresh);
  const text = '{"part":"3001","studs":[1,2],"extra":{"deep":[{"n":1}]}}';

  const first = reads.decoded(Stud, reads.parsed(text), "a.json");
  const again = reads.decoded(Stud, reads.parsed(`${text}`), "b.json");
  const otherSchema = reads.decoded(Named, reads.parsed(text), "a.json");
  const otherText = reads.decoded(Stud, reads.parsed(text.replace("3001", "3002")), "c.json");

  expect(again).toBe(first);
  expect(first).toEqual({ part: "3001", studs: [1, 2], extra: { deep: [{ n: 1 }] } });
  expect(otherSchema).toEqual({ part: "3001" });
  expect(otherText.part).toBe("3002");
  expect(calls).toEqual({ parsed: 2, decoded: 3, unpacked: 0 });
  expect(Object.isFrozen(first)).toBe(true);
  expect(Object.isFrozen((first.extra as { deep: ReadonlyArray<object> }).deep[0])).toBe(true);
  expect(() => Object.assign(first, { part: "3003" })).toThrow(TypeError);
});

it("leaves every list unfrozen, because a loop over a frozen list runs far slower, and still checks a file that is a list once", () => {
  const { afresh, calls } = counted();
  const reads = new BundleFileReadsOnce(afresh);
  const Parts = v.array(Named);
  const text = '[{"part":"3001"},{"part":"3002"}]';

  const first = reads.decoded(Parts, reads.parsed(text), "parts.json");
  const again = reads.decoded(Parts, reads.parsed(text), "parts.json");

  expect(again).toBe(first);
  expect(calls).toEqual({ parsed: 1, decoded: 1, unpacked: 0 });
  expect(Object.isFrozen(first)).toBe(false);
  expect(Object.isFrozen(first[0])).toBe(true);
});

it("checks once a value held inside data it already checked, which is how a pack's records are read", () => {
  const { afresh, calls } = counted();
  const reads = new BundleFileReadsOnce(afresh);
  const Pack = v.object({ files: v.record(v.string(), v.unknown()) });
  const pack = reads.decoded(Pack, reads.parsed('{"files":{"3001.json":{"part":"3001"}}}'), "pack");

  const first = reads.decoded(Named, pack.files["3001.json"], "3001.json");
  const again = reads.decoded(Named, pack.files["3001.json"], "3001.json");

  expect(again).toBe(first);
  expect(calls.decoded).toBe(2);
});

it("checks a value it never parsed afresh every time, so an edit its owner makes between two reads is read", () => {
  const { afresh, calls } = counted();
  const reads = new BundleFileReadsOnce(afresh);
  const owned = { part: "3001" };

  const before = reads.decoded(Named, owned, "owned");
  owned.part = "3002";
  const after = reads.decoded(Named, owned, "owned");

  expect([before.part, after.part]).toEqual(["3001", "3002"]);
  expect(Object.isFrozen(owned)).toBe(false);
  expect(calls.decoded).toBe(2);
});

it("keeps no failed read: a text that doesn't parse and data that doesn't fit its schema fail again the next time, naming that read's file", () => {
  const reads = new BundleFileReadsOnce();
  const unfit = '{"part":7}';

  expect(() => reads.parsed("{")).toThrow(SyntaxError);
  expect(() => reads.parsed("{")).toThrow(SyntaxError);
  expect(() => reads.decoded(Named, reads.parsed(unfit), "first.json")).toThrow(/^first\.json: /u);
  expect(() => reads.decoded(Named, reads.parsed(unfit), "second.json")).toThrow(
    /^second\.json: /u,
  );
});

it("unpacks one pack's bytes once whichever path names them, unpacks different bytes apart, and tries a broken pack again", async () => {
  const { afresh, calls } = counted();
  const reads = new BundleFileReadsOnce(afresh);
  const one = await gzipped(encodeCatalogPack([["a.json", new TextEncoder().encode("{}")]]));
  const other = await gzipped(encodeCatalogPack([["b.json", new TextEncoder().encode("[]")]]));
  const broken = new Uint8Array([1, 2, 3]).buffer;

  const [first, again, apart] = await Promise.all([
    reads.unpacked(one, "standard/pack.bin"),
    reads.unpacked(one.slice(0), "low/pack.bin"),
    reads.unpacked(other, "standard/other.bin"),
  ]);
  await expect(reads.unpacked(broken, "first.bin")).rejects.toThrow(/first\.bin/u);
  await expect(reads.unpacked(broken, "second.bin")).rejects.toThrow(/second\.bin/u);

  expect(again).toBe(first);
  expect([...first.keys()]).toEqual(["a.json"]);
  expect([...apart.keys()]).toEqual(["b.json"]);
  expect(calls.unpacked).toBe(4);
});
