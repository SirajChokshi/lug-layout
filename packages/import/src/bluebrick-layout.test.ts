import { readFile } from "node:fs/promises";
import { connectorPose } from "@brr/domain";
import { posesJoin16 } from "@brr/math";
import { CrosswalkFile, TrackCatalog, TrackShape } from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { expect, it } from "vitest";
import { blueBrickLayout, type BlueBrickBundle } from "./bluebrick-layout.ts";
import { BrickCompiler } from "./brick-compiler.ts";
import { LdrawMirror, type FetchFunction, type MirrorSource } from "./ldraw-mirror.ts";
import { bundlePartId } from "./model-import.ts";

const bundleRoot = new URL("../../../tools/asset-pipeline/dist/bundle/standard/", import.meta.url);
const pinnedLibraries = [
  new URL("../../../.cache/ldraw/", import.meta.url),
  new URL("../../../.cache/ldraw-audit/", import.meta.url),
];
const blueBrickFixtures = new URL("../../test-fixtures/bluebrick/", import.meta.url);
const HTTP_NOT_FOUND = 404;
const LAYOUT_TIMEOUT_MS = 60_000;

interface Manifest {
  readonly source: MirrorSource;
  readonly crosswalk: { readonly file: string };
  readonly colors: ReadonlyArray<{ readonly code: number }>;
  readonly models: ReadonlyArray<{ readonly name: string; readonly origin: string }>;
  readonly trackCatalog: unknown;
  readonly trackShapes: ReadonlyArray<unknown>;
}

async function pinnedText(path: string): Promise<string | null> {
  for (const root of pinnedLibraries) {
    const text = await readFile(new URL(path, root), "utf8").catch(() => null);
    if (text !== null) return text;
  }
  return null;
}

const pinnedMirror: FetchFunction = async (url) => {
  const path = /\/ldraw\/(?<path>.+)$/u.exec(url)?.groups?.["path"];
  const text = path === undefined ? null : await pinnedText(path);
  return text === null ? new Response(null, { status: HTTP_NOT_FOUND }) : new Response(text);
};

function brickKey(layer: number, brick: number): string {
  return `${layer}/${brick}`;
}

async function bundleJson(file: string): Promise<unknown> {
  return JSON.parse(await readFile(new URL(file, bundleRoot), "utf8"));
}

async function bundleInputs() {
  const manifest = (await bundleJson("manifest.json")) as Manifest;
  const compiler = new BrickCompiler(new WebAssembly.Module(await engineModuleBytes("compiler")));
  const crosswalk = decodedOrThrow(
    decode(CrosswalkFile, await bundleJson(manifest.crosswalk.file)),
    manifest.crosswalk.file,
  );
  const trackCatalog = decodedOrThrow(decode(TrackCatalog, manifest.trackCatalog), "trackCatalog");
  const bundle: BlueBrickBundle = {
    source: manifest.source,
    colors: manifest.colors.map((color) => color.code),
    omrModels: manifest.models.filter((model) => model.origin === "omr").map((model) => model.name),
    bricklinkParts: crosswalk.bricklinkParts,
    aliases: crosswalk.bluebrickParts ?? {},
    track: {
      trackCatalog,
      trackShapes: manifest.trackShapes.map((shape) =>
        decodedOrThrow(decode(TrackShape, shape), "trackShapes"),
      ),
    },
  };
  return { compiler, bundle, mirror: new LdrawMirror(manifest.source, pinnedMirror) };
}

it(
  "lays a member's BlueBrick track as catalog pieces, each track brick once, with every link BlueBrick drew between them joined exactly",
  async () => {
    const { compiler, bundle, mirror } = await bundleInputs();
    const bytes = await readFile(new URL("sample_track01.bbm", blueBrickFixtures));
    const read = compiler.readBlueBrick(bytes);
    if (read.status !== "read") throw new Error(read.message);

    const layout = await blueBrickLayout(compiler, mirror, bytes, bundle);

    const trackParts = new Set(bundle.track.trackCatalog.pieces.map((piece) => piece.part));
    const outcomes = new Map(layout.mapping.map((entry) => [entry.id, entry.outcome]));
    const trackBricks = read.map.layers.flatMap((layer, l) =>
      layer.kind !== "brick"
        ? []
        : layer.bricks.flatMap((brick, b) => {
            const outcome = outcomes.get(brick.part);
            return outcome?.kind === "part" && trackParts.has(bundlePartId(outcome.part))
              ? [brickKey(l, b)]
              : [];
          }),
    );
    const laid = new Map(
      layout.track.flatMap(({ pieces }) =>
        pieces.map((piece) => [brickKey(piece.brick.layer, piece.brick.brick), piece] as const),
      ),
    );
    const ends = (key: string) => {
      const piece = laid.get(key);
      const def = bundle.track.trackCatalog.pieces[piece?.catalogIndex ?? -1];
      if (!piece || !def) throw new Error(`${key} wasn't laid`);
      const connectors = def.connectors.map((connector) => connector.pose);
      return connectors.map((_, end) =>
        connectorPose({ piece: { id: def.id, connectors }, placement: piece.placement }, end),
      );
    };
    const unjoined = read.map.layers.flatMap((layer, l) =>
      layer.kind !== "brick"
        ? []
        : layer.bricks.flatMap((brick, b) =>
            brick.connections.flatMap(({ link }) => {
              const from = brickKey(l, b);
              const to = link === null ? null : brickKey(link.layer, link.brick);
              if (to === null || !laid.has(from) || !laid.has(to)) return [];
              const joined = ends(from).some((end) =>
                ends(to).some((other) => posesJoin16(end, other)),
              );
              return joined ? [] : [`${from}>${to}`];
            }),
          ),
    );

    expect(trackBricks.length).toBeGreaterThan(0);
    expect(layout.track.flatMap(({ pieces }) => pieces).length).toBe(trackBricks.length);
    expect([...laid.keys()].toSorted()).toEqual(trackBricks.toSorted());
    expect(layout.trackIssues).toEqual([]);
    expect(unjoined).toEqual([]);
  },
  LAYOUT_TIMEOUT_MS,
);

it(
  "joins a member's three runs of 9V track into one exact layout through its two points, which the alias table maps to track pieces",
  async () => {
    const { compiler, bundle, mirror } = await bundleInputs();
    const bytes = await readFile(new URL("sample_track01.bbm", blueBrickFixtures));
    const read = compiler.readBlueBrick(bytes);
    if (read.status !== "read") throw new Error(read.message);
    const bricks = read.map.layers.reduce(
      (count, layer) => count + (layer.kind === "brick" ? layer.bricks.length : 0),
      0,
    );

    const layout = await blueBrickLayout(compiler, mirror, bytes, bundle);

    expect(layout.track.map(({ pieces }) => pieces.length)).toEqual([bricks]);
    expect(layout.trackIssues).toEqual([]);
  },
  LAYOUT_TIMEOUT_MS,
);

it("refuses a file the BlueBrick reader refuses, with the reader's reason", async () => {
  const { compiler, bundle, mirror } = await bundleInputs();
  const bytes = new TextEncoder().encode("<Map><Version>99</Version></Map>");

  await expect(blueBrickLayout(compiler, mirror, bytes, bundle)).rejects.toThrow(
    "this map was saved by a newer BlueBrick (data version 99)",
  );
});

it("refuses a map with one damaged character in a closing tag with the start and end of the reader's reason, however much of the file the reader quotes", async () => {
  const compiler = new BrickCompiler(new WebAssembly.Module(await engineModuleBytes("compiler")));
  const source = { repo: "", commit: "", root: "" };
  const unasked = new LdrawMirror(source, () => Promise.reject(new Error("the mirror is asked")));
  const town = await readFile(new URL("club-town.bbm", blueBrickFixtures), "utf8");
  const damaged = town.replace("</Version>", "</Version'>");
  const refusalOf = async (map: string): Promise<string> => {
    const refusal: unknown = await blueBrickLayout(
      compiler,
      unasked,
      new TextEncoder().encode(map),
      {
        source,
        colors: [],
        omrModels: [],
        bricklinkParts: {},
        aliases: {},
        track: { trackCatalog: { n: 16, pieces: [] }, trackShapes: [] },
      },
    ).catch((error: unknown) => error);
    return refusal instanceof Error ? refusal.message : "";
  };
  const read = compiler.readBlueBrick(new TextEncoder().encode(damaged));
  const quoted = read.status === "rejected" ? read.message : "";

  const reason = await refusalOf(damaged);
  const longer = await refusalOf(damaged.replace("<Comment>", `<Comment>${"a ".repeat(500_000)}`));

  expect(quoted.length).toBeGreaterThan(700);
  expect(reason).toBe(
    `${quoted.slice(0, 400)} … (${quoted.length - 520} characters left out) … ${quoted.slice(-120)}`,
  );
  expect(longer).toBe(
    `${quoted.slice(0, 400)} … (${(quoted.length + 1_000_000 - 520).toLocaleString("en-US")} characters left out) … ${quoted.slice(-120)}`,
  );
});
