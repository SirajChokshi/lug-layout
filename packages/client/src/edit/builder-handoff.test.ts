import {
  BASE_LAYER,
  canonicalJson,
  decodeWorldShard,
  isNewerStations,
  shardEntry,
  stationsFile,
  worldHeader,
  worldManifest,
  worldShards,
  worldTrack,
  type ConsistPieceV1,
  type ConsistRecordV2,
  type PlacementRecordV2,
  type TrackRecordV2,
  type WorldArchive,
  type WorldHeader,
} from "@brr/schema/world";
import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { builderArchive, returnBuilderArchive } from "./builder-handoff.ts";

const STARTER = new URL("../../../../apps/web/starters/train-loop/", import.meta.url);
const starterShards = readdirSync(new URL("shards/", STARTER)).flatMap((name) => {
  const decoded = decodeWorldShard(
    JSON.parse(readFileSync(new URL(`shards/${name}`, STARTER), "utf8")),
    name,
  );
  if (!decoded.ok) throw new Error(`can't read ${name}`);
  return [decoded.value];
});
const starterManifest = JSON.parse(readFileSync(new URL("manifest.json", STARTER), "utf8")) as {
  consists: ConsistRecordV2[];
};
const starterTrain = starterManifest.consists[0];
if (!starterTrain) throw new Error("the starter has a train");
function starterTrack(matches: (piece: TrackRecordV2) => boolean): TrackRecordV2 {
  const found = worldTrack(starterShards).find(matches);
  if (!found) throw new Error("the starter has the expected track piece");
  return found;
}
const adaTrack = starterTrack(
  (piece) =>
    starterTrain.track.on === "track" &&
    piece.ref === starterTrain.track.ref &&
    JSON.stringify(piece.position) === JSON.stringify(starterTrain.track.position),
);
const graceTrack = starterTrack((piece) => piece.index !== adaTrack.index);

const ADA = 0;
const GRACE = 1;

function onTrack(piece: TrackRecordV2): ConsistPieceV1 {
  return {
    on: "track",
    ref: piece.ref,
    heading: piece.heading,
    position: piece.position,
    yPlates: piece.yPlates,
  };
}

function archive(
  placements: ReadonlyArray<PlacementRecordV2>,
  track: ReadonlyArray<TrackRecordV2>,
  extra: Partial<WorldHeader> = {},
  stations: WorldArchive["stations"] = undefined,
): WorldArchive {
  const shards = worldShards(
    placements,
    track.map((piece, index) => ({ ...piece, index })),
  );
  return {
    manifest: worldManifest(
      {
        name: "Club show",
        bundleVersion: "test",
        view: { targetX: 0, targetY: 0, targetZ: 0, distance: 1000, yaw: 0, pitch: 1 },
        disclaimer: "Test world",
        layers: [BASE_LAYER],
        ...extra,
      },
      shards.map(shardEntry),
    ),
    shards,
    notes: [],
    ...(stations ? { stations } : {}),
    credits: "",
    imports: [],
  };
}

const adaTrain: ConsistRecordV2 = { ...starterTrain, owner: ADA };
const graceTrain: ConsistRecordV2 = {
  ...starterTrain,
  owner: GRACE,
  track: onTrack(graceTrack),
};

function club(): WorldArchive {
  return archive(
    [
      { ref: "ldraw:3001", color: 4, x: 0, z: 0, yPlates: 0, rot: 0, owner: ADA, group: 3 },
      { ref: "ldraw:3001", color: 1, x: 200, z: 0, yPlates: 0, rot: 0, group: 3 },
    ],
    [
      { ...adaTrack, group: 1 },
      { ...graceTrack, group: 2 },
    ],
    {
      contributors: [
        { id: ADA, name: "Ada", color: "#1f77b4" },
        { id: GRACE, name: "Grace", color: "#d62728" },
      ],
      groups: [
        { id: 1, name: "Ada's track", owner: ADA },
        { id: 2, name: "Grace's track", owner: GRACE },
        { id: 3, name: "Grace's town", owner: GRACE },
      ],
      consists: [adaTrain, graceTrain],
    },
    stationsFile(
      [
        {
          id: 0,
          piece: onTrack(graceTrack),
          route: 0,
          direction: "forward",
          offsetSixteenths: 0,
          stopSide: "left",
          dwellTicks: 10,
        },
        {
          id: 1,
          piece: onTrack(adaTrack),
          route: 0,
          direction: "forward",
          offsetSixteenths: 0,
          stopSide: "left",
          dwellTicks: 10,
        },
      ],
      [
        { train: graceTrain.track, stops: [0, 1] },
        { train: adaTrain.track, stops: [1, 0] },
      ],
      2,
    ) ?? undefined,
  );
}

function withoutAdaTrack(sent: WorldArchive): WorldArchive {
  const placements = sent.shards.flatMap((shard) => shard.placements);
  const { consists: _consists, ...header } = worldHeader(sent.manifest);
  return archive(placements, [], header);
}

it("returns an unchanged contribution with its shared group, both builders' train routes and the club's third-party setting", () => {
  const current = club();
  const sent = builderArchive(current, ADA);
  expect(sent.manifest.groups).toEqual(
    expect.arrayContaining([{ id: 3, name: "Grace's town", owner: GRACE }]),
  );
  const returned: WorldArchive = {
    ...sent,
    manifest: { ...sent.manifest, allowThirdParty: true },
  };
  const merged = returnBuilderArchive(current, returned, ADA);

  expect(merged.shards.flatMap((shard) => shard.placements)).toEqual(
    current.shards.flatMap((shard) => shard.placements),
  );
  expect(merged.manifest.groups).toEqual(current.manifest.groups);
  expect(merged.manifest.contributors).toEqual(current.manifest.contributors);
  expect(merged.stations).toEqual(current.stations);
  expect(merged.manifest.allowThirdParty).toBeUndefined();
});

function withInventory(world: WorldArchive, name: string): WorldArchive {
  return {
    ...world,
    manifest: {
      ...world.manifest,
      contributors: (world.manifest.contributors ?? []).map((builder) => ({
        ...builder,
        inventory: { name, csv: "Part,Color,Quantity\n3001,4,3\n" },
      })),
    },
  };
}

it("takes the returning builder's inventory when the club has none for them, and keeps one the club has", () => {
  const current = club();
  const returned = withInventory(builderArchive(current, ADA), "returned.csv");
  const inventories = (world: WorldArchive) =>
    returnBuilderArchive(world, returned, ADA).manifest.contributors?.map(
      (builder) => builder.inventory?.name ?? "none",
    );

  expect([inventories(current), inventories(withInventory(current, "club.csv"))]).toEqual([
    ["returned.csv", "none"],
    ["club.csv", "club.csv"],
  ]);
});

it("refuses a return that removes another builder's train support or station stops", () => {
  const current = club();
  const sent = builderArchive(current, ADA);
  const graceOnAda: WorldArchive = {
    ...current,
    manifest: {
      ...current.manifest,
      consists: [{ ...graceTrain, track: onTrack(adaTrack) }],
    },
  };
  expect(() => returnBuilderArchive(graceOnAda, withoutAdaTrack(sent), ADA)).toThrow(
    /removes the track or model under Grace's/,
  );
  expect(() => returnBuilderArchive(current, withoutAdaTrack(sent), ADA)).toThrow(
    /removes a station on another train's route/,
  );
});

it("remaps other builders' stops when the returned station has a different identifier", () => {
  const current = club();
  const sent = builderArchive(current, ADA);
  const stations = sent.stations;
  if (!stations || isNewerStations(stations)) throw new Error("the contribution has stations");
  const returned: WorldArchive = {
    ...sent,
    stations: {
      ...stations,
      stations: stations.stations.map((station) => ({ ...station, id: 0, dwellTicks: 20 })),
      routes: (stations.routes ?? []).map((route) => ({ ...route, stops: [0] })),
    },
  };
  const merged = returnBuilderArchive(current, returned, ADA);
  const result = merged.stations;
  if (!result || isNewerStations(result)) throw new Error("the merged world has stations");
  const graceRoute = result.routes?.find(
    (route) => JSON.stringify(route.train) === JSON.stringify(graceTrain.track),
  );
  expect(
    graceRoute?.stops.map((id) => {
      const station = result.stations.find((entry) => entry.id === id);
      return [station?.piece, station?.dwellTicks];
    }),
  ).toEqual([
    [onTrack(graceTrack), 10],
    [onTrack(adaTrack), 20],
  ]);
});

it("refuses a return that removes a model supporting another builder's train", () => {
  const current = club();
  const sent = builderArchive(current, ADA);
  const supported: WorldArchive = {
    ...current,
    manifest: {
      ...current.manifest,
      consists: [
        {
          ...graceTrain,
          name: "Express",
          track: {
            on: "model",
            ref: "ldraw:3001",
            color: 4,
            x: 0,
            z: 0,
            yPlates: 0,
            rot: 0,
            piece: 0,
          },
        },
      ],
    },
  };
  const returned = archive([], worldTrack(sent.shards), worldHeader(sent.manifest), sent.stations);
  expect(() => returnBuilderArchive(supported, returned, ADA)).toThrow(
    /removes the track or model under Grace's Express/,
  );
});

it("exports and returns directly owned track inside another builder's group with its group and owner kept", () => {
  const original = club();
  const direct = { ...withoutGroup(adaTrack), owner: ADA, group: 3 };
  const current = archive(
    original.shards.flatMap((shard) => shard.placements),
    worldTrack(original.shards).map((piece) => (piece.group === 1 ? direct : piece)),
    worldHeader(original.manifest),
    original.stations,
  );
  const sent = builderArchive(current, ADA);
  expect(worldTrack(sent.shards).map(({ owner, group }) => ({ owner, group }))).toEqual([
    { owner: ADA, group: 3 },
  ]);
  const merged = returnBuilderArchive(current, sent, ADA);
  expect(trackRecords(merged)).toEqual(trackRecords(current));
  expect(merged.manifest.groups).toEqual(current.manifest.groups);
  expect(merged.stations).toEqual(current.stations);
});

function trackRecords(world: WorldArchive): string[] {
  return worldTrack(world.shards)
    .map(({ index: _index, ...piece }) => canonicalJson(piece))
    .toSorted();
}

function withoutGroup(piece: TrackRecordV2): Omit<TrackRecordV2, "group"> {
  const { group: _group, ...rest } = piece;
  return rest;
}

it("sends and returns the signals on a builder's models and keeps the other builders' signals", () => {
  const ada = { ref: "ldraw:3001", color: 4, x: 0, z: 0, yPlates: 0, rot: 0 } as const;
  const grace = { ref: "ldraw:3001", color: 1, x: 200, z: 0, yPlates: 0, rot: 0 } as const;
  const current = archive(
    [
      { ...ada, owner: ADA },
      { ...grace, owner: GRACE },
    ],
    [],
    {
      contributors: [
        { id: ADA, name: "Ada", color: "#1f77b4" },
        { id: GRACE, name: "Grace", color: "#d62728" },
      ],
    },
    stationsFile([], [], 0, [
      { ...ada, state: "stop" },
      { ...grace, state: "go" },
    ]) ?? undefined,
  );
  const sent = builderArchive(current, ADA);
  expect(sent.stations).toEqual(stationsFile([], [], 0, [{ ...ada, state: "stop" }]));

  const returned = archive(
    [{ ...ada, owner: ADA }],
    [],
    worldHeader(sent.manifest),
    stationsFile([], [], 0, [{ ...ada, state: "go" }]) ?? undefined,
  );
  expect(returnBuilderArchive(current, returned, ADA).stations).toEqual(
    stationsFile([], [], 0, [
      { ...grace, state: "go" },
      { ...ada, state: "go" },
    ]),
  );
});
