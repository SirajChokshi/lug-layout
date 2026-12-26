import { withSettledEnds } from "@brr/domain";
import {
  BASE_LAYER_ID,
  CONTRIBUTOR_ID_MAX,
  GROUP_ID_MAX,
  LAYER_ID_MAX,
  WORLD_NAME_MAX_LENGTH,
  canonicalJson,
  isNewerStations,
  noteShardEntry,
  noteShards,
  referencedImports,
  shardEntry,
  stationsFile,
  worldHeader,
  worldManifest,
  worldNotes,
  worldShards,
  worldTrack,
  type ConsistPieceV1,
  type ConsistRecordV2,
  type ContributorRecordV2,
  type GroupRecordV2,
  type LayerRecordV2,
  type NoteRecordV2,
  type PlacementRecordV1,
  type PlacementRecordV2,
  type StationRecordV1,
  type StationRouteV1,
  type StoredStations,
  type TrackRecordV2,
  type WorldArchive,
} from "@brr/schema/world";
import { builderOf } from "../bom/builders.ts";
import { variantSourceTag } from "../catalog/catalog-listing.ts";

export type BuilderFormat = "world" | "kit";

interface Tagged {
  readonly owner?: number;
  readonly group?: number;
  readonly layer?: number;
}

function modelKey(record: PlacementRecordV1): string {
  return JSON.stringify([record.ref, record.color, record.x, record.z, record.yPlates, record.rot]);
}

function trackKey(record: Pick<TrackRecordV2, "ref" | "heading" | "position" | "yPlates">): string {
  return JSON.stringify([record.ref, record.heading, record.position, record.yPlates]);
}

function pieceKey(piece: ConsistPieceV1): string {
  switch (piece.on) {
    case "track":
      return `track:${trackKey(piece)}`;
    case "model":
      return `model:${modelKey(piece)}`;
    default: {
      const unhandled: never = piece;
      throw new Error(`unhandled piece ${String(unhandled)}`);
    }
  }
}

function groupMap(groups: ReadonlyArray<GroupRecordV2>): Map<number, GroupRecordV2> {
  return new Map(groups.map((group) => [group.id, group]));
}

function ownersOf(archive: WorldArchive) {
  const groups = groupMap(archive.manifest.groups ?? []);
  const lookup = { group: (id: number) => groups.get(id) };
  const record = (item: Tagged): number | null => builderOf(item.owner, item.group, lookup);
  const pieces = new Map<string, number | null>();
  for (const shard of archive.shards) {
    for (const placement of shard.placements)
      pieces.set(`model:${modelKey(placement)}`, record(placement));
    for (const track of shard.track) pieces.set(`track:${trackKey(track)}`, record(track));
  }
  const train = (consist: ConsistRecordV2): number | null =>
    consist.owner ?? pieces.get(pieceKey(consist.track)) ?? null;
  return { groups, record, pieces, train };
}

function stationsOf(stations: StoredStations | undefined): {
  readonly stations: ReadonlyArray<StationRecordV1>;
  readonly routes: ReadonlyArray<StationRouteV1>;
  readonly nextId: number;
} {
  if (isNewerStations(stations)) {
    throw new Error("the stations were saved by a newer version of this app");
  }
  if (!stations) return { stations: [], routes: [], nextId: 0 };
  return {
    stations: stations.stations,
    routes: stations.routes ?? [],
    nextId: stations.nextId ?? Math.max(-1, ...stations.stations.map((station) => station.id)) + 1,
  };
}

function stationLocation(station: StationRecordV1): string {
  return canonicalJson([station.piece, station.route, station.direction, station.offsetSixteenths]);
}

function settle(notes: ReadonlyArray<NoteRecordV2>, placements: ReadonlyArray<PlacementRecordV2>) {
  const placed = new Set(placements.map(modelKey));
  return withSettledEnds(notes, (end) => (placed.has(modelKey(end)) ? end : null)).map(
    (note, index) => ({ ...note, index }),
  );
}

function noteBelongs(
  note: NoteRecordV2,
  builder: number,
  pieces: ReadonlyMap<string, number | null>,
): boolean {
  if (note.owner !== undefined) return note.owner === builder;
  if (note.kind !== "ruler") return false;
  const ends = [note.from, note.to].flatMap((end) =>
    end.on === "model" ? [pieces.get(`model:${modelKey(end)}`) ?? null] : [],
  );
  return ends.length > 0 && ends.every((owner) => owner === builder);
}

function ancestors(
  group: number | undefined,
  groups: ReadonlyMap<number, GroupRecordV2>,
): GroupRecordV2[] {
  const chain: GroupRecordV2[] = [];
  let at = group;
  while (at !== undefined) {
    const found = groups.get(at);
    if (!found || chain.includes(found)) break;
    chain.push(found);
    at = found.parent;
  }
  return chain;
}

function withAncestors(
  records: ReadonlyArray<Tagged>,
  groups: ReadonlyMap<number, GroupRecordV2>,
): Set<number> {
  return new Set(
    records.flatMap((record) => ancestors(record.group, groups).map((group) => group.id)),
  );
}

function without<T extends object, K extends keyof T>(value: T, key: K): Omit<T, K> {
  const copy = { ...value };
  delete copy[key];
  return copy;
}

function filesOf(
  archive: WorldArchive,
  shards: WorldArchive["shards"],
  consists: ReadonlyArray<ConsistRecordV2>,
): WorldArchive["imports"] {
  const wanted = new Set(referencedImports(shards, consists));
  const queue = [...wanted];
  for (const sha256 of queue) {
    const file = archive.imports.find((candidate) => candidate.sha256 === sha256);
    if (!file) continue;
    const tag = variantSourceTag(new TextDecoder().decode(file.bytes.subarray(0, 1024)));
    if (tag === null) continue;
    for (const source of archive.imports) {
      if (source.sha256 !== sha256 && source.sha256.startsWith(tag) && !wanted.has(source.sha256)) {
        wanted.add(source.sha256);
        queue.push(source.sha256);
      }
    }
  }
  return archive.imports.filter((file) => wanted.has(file.sha256));
}

function assemble(
  header: ReturnType<typeof worldHeader>,
  placements: ReadonlyArray<PlacementRecordV2>,
  track: ReadonlyArray<TrackRecordV2>,
  notes: ReadonlyArray<NoteRecordV2>,
  stations: StoredStations | null,
  credits: string,
  imports: WorldArchive["imports"],
): WorldArchive {
  const shards = worldShards(
    placements,
    track.map((piece, index) => ({ ...piece, index })),
  );
  const settled = settle(notes, placements);
  const notesWritten = noteShards(settled);
  return {
    manifest: worldManifest(header, shards.map(shardEntry), notesWritten.map(noteShardEntry)),
    shards,
    notes: notesWritten,
    ...(stations ? { stations } : {}),
    credits,
    imports,
  };
}

function builderIn(archive: WorldArchive, id: number): ContributorRecordV2 {
  const builder = archive.manifest.contributors?.find((candidate) => candidate.id === id);
  if (!builder) throw new Error("this builder is no longer in the world");
  return builder;
}

export function builderArchive(
  archive: WorldArchive,
  builderId: number,
  returning = false,
): WorldArchive {
  const builder = builderIn(archive, builderId);
  const owners = ownersOf(archive);
  const selected = (owner: number | null): boolean =>
    owner === builderId || (returning && owner === null);

  const keptGroups = new Map<number, GroupRecordV2>();
  const keepGroups = (group: number | undefined): number | undefined => {
    const chain = ancestors(group, owners.groups);
    for (const entry of chain) keptGroups.set(entry.id, entry);
    return chain[0]?.id;
  };

  const placements: PlacementRecordV2[] = [];
  const track: TrackRecordV2[] = [];
  for (const shard of archive.shards) {
    for (const placement of shard.placements) {
      if (!selected(owners.record(placement))) continue;
      const group = keepGroups(placement.group);
      const base = without(placement, "group");
      placements.push({
        ...base,
        owner: builderId,
        ...(group === undefined ? {} : { group }),
      });
    }
  }
  for (const piece of worldTrack(archive.shards)) {
    if (!selected(owners.record(piece))) continue;
    const group = keepGroups(piece.group);
    const base = without(piece, "group");
    track.push({ ...base, ...(group === undefined ? {} : { group }) });
  }

  const allNotes = worldNotes(archive.notes);
  const notes = allNotes
    .filter(
      (note) =>
        noteBelongs(note, builderId, owners.pieces) || (returning && note.owner === undefined),
    )
    .map((note) => ({ ...note, owner: builderId }));

  const includedPieces = new Set([
    ...placements.map((placement) => `model:${modelKey(placement)}`),
    ...track.map((piece) => `track:${trackKey(piece)}`),
  ]);
  const consists: ConsistRecordV2[] = [];
  for (const consist of archive.manifest.consists ?? []) {
    if (!selected(owners.train(consist))) continue;
    if (!includedPieces.has(pieceKey(consist.track))) {
      throw new Error(
        `${consist.name ?? "a train"} of ${builder.name} stands on track outside ${builder.name}'s contribution; move the train or group that track with ${builder.name}'s work first`,
      );
    }
    consists.push({ ...consist, owner: builderId });
  }

  if (placements.length + track.length + notes.length + consists.length === 0) {
    throw new Error(`${builder.name} has no models, track or notes in this world`);
  }

  const looseTrack = track.some((piece) => {
    const group = piece.group;
    return builderOf(piece.owner, group, { group: (id) => keptGroups.get(id) }) !== builderId;
  });
  if (looseTrack) {
    let id = 0;
    while (keptGroups.has(id) || owners.groups.has(id)) id++;
    if (id > GROUP_ID_MAX) throw new Error("this world has no free group");
    keptGroups.set(id, { id, name: builder.name, owner: builderId });
    for (let i = 0; i < track.length; i++) {
      const piece = track[i];
      if (
        piece &&
        builderOf(piece.owner, piece.group, { group: (at) => keptGroups.get(at) }) !== builderId
      ) {
        if (piece.group !== undefined) {
          const chain = ancestors(piece.group, keptGroups);
          const root = chain.at(-1);
          if (root) keptGroups.set(root.id, { ...root, owner: builderId });
        } else {
          track[i] = { ...piece, group: id };
        }
      }
    }
    if (!track.some((piece) => piece.group === id)) keptGroups.delete(id);
  }

  const usedLayers = new Set<number>([BASE_LAYER_ID]);
  for (const record of [...placements, ...track, ...notes]) {
    if (record.layer !== undefined) usedLayers.add(record.layer);
  }
  const noteLayer = archive.manifest.layers.find((layer) => layer.kind === "notes");
  if (noteLayer) usedLayers.add(noteLayer.id);
  const layers = archive.manifest.layers.filter((layer) => usedLayers.has(layer.id));

  const sourceStations = stationsOf(archive.stations);
  const stations = sourceStations.stations.filter((station) =>
    includedPieces.has(pieceKey(station.piece)),
  );
  const stationIds = new Set(stations.map((station) => station.id));
  const trainPieces = new Set(consists.map((consist) => pieceKey(consist.track)));
  const routes = sourceStations.routes.flatMap((route) => {
    if (!trainPieces.has(pieceKey(route.train))) return [];
    const stops = route.stops.filter((stop) => stationIds.has(stop));
    return stops.length > 0 ? [{ ...route, stops }] : [];
  });

  const shards = worldShards(
    placements,
    track.map((piece, index) => ({ ...piece, index })),
  );
  const imports = filesOf(archive, shards, consists);
  const groups = [...keptGroups.values()].toSorted((a, b) => a.id - b.id);
  const suffix = ` — ${archive.manifest.name}`;
  const name = `${builder.name}${suffix}`.slice(0, WORLD_NAME_MAX_LENGTH).trim();
  const models = imports.map((file) => file.sha256).toSorted();

  return assemble(
    {
      name,
      bundleVersion: archive.manifest.bundleVersion,
      view: archive.manifest.view,
      disclaimer: archive.manifest.disclaimer,
      layers,
      contributors: [
        builder,
        ...(archive.manifest.contributors ?? []).filter(
          (other) => other.id !== builderId && groups.some((group) => group.owner === other.id),
        ),
      ],
      ...(groups.length > 0 ? { groups } : {}),
      ...(consists.length > 0 ? { consists } : {}),
      ...(models.length > 0 ? { models } : {}),
      ...(archive.manifest.event ? { event: archive.manifest.event } : {}),
      ...(archive.manifest.allowThirdParty ? { allowThirdParty: true } : {}),
    },
    placements,
    track,
    notes,
    stationsFile(stations, routes, stations.length > 0 ? sourceStations.nextId : 0),
    archive.credits,
    imports,
  );
}

function returnedBuilder(returned: WorldArchive, target: ContributorRecordV2): number | null {
  const roster = returned.manifest.contributors ?? [];
  if (roster.length === 0) return null;
  const named = roster.filter((builder) => builder.name === target.name);
  const exact = named.find((builder) => builder.id === target.id);
  if (exact) return exact.id;
  if (named.length === 1 && named[0]) return named[0].id;
  const coloured = named.filter((builder) => builder.color === target.color);
  if (coloured.length === 1 && coloured[0]) return coloured[0].id;
  if (named.length > 1) {
    throw new Error(`the file has several builders named ${target.name}`);
  }
  throw new Error(
    `the file belongs to ${roster.map((builder) => builder.name).join(", ")}, and ${target.name} isn't in it`,
  );
}

function freeId(used: ReadonlySet<number>, preferred: number, max: number): number {
  if (!used.has(preferred)) return preferred;
  for (let id = 0; id <= max; id++) if (!used.has(id)) return id;
  throw new Error("this world has no free identifier");
}

export function returnBuilderArchive(
  current: WorldArchive,
  returned: WorldArchive,
  builderId: number,
): WorldArchive {
  const target = builderIn(current, builderId);
  const source = returnedBuilder(returned, target);
  const here = ownersOf(current);
  const there = ownersOf(returned);

  const foreign = new Set<number>();
  const checkOwner = (owner: number | null): void => {
    if (owner !== null && owner !== source) foreign.add(owner);
  };
  for (const shard of returned.shards) {
    for (const placement of shard.placements) checkOwner(there.record(placement));
    for (const piece of shard.track) checkOwner(there.record(piece));
  }
  for (const consist of returned.manifest.consists ?? []) checkOwner(there.train(consist));
  for (const note of worldNotes(returned.notes)) checkOwner(note.owner ?? null);
  if (foreign.size > 0) {
    const names = (returned.manifest.contributors ?? [])
      .filter((builder) => foreign.has(builder.id))
      .map((builder) => builder.name);
    throw new Error(
      `the file also holds work by ${names.join(", ")}; return only ${target.name}'s contribution`,
    );
  }

  const currentPlacements = current.shards.flatMap((shard) => shard.placements);
  const currentTrack = worldTrack(current.shards);
  const currentNotes = worldNotes(current.notes);
  const currentTrains = current.manifest.consists ?? [];

  const keptPlacements = currentPlacements.filter((p) => here.record(p) !== builderId);
  const keptTrack = currentTrack.filter((t) => here.record(t) !== builderId);
  const keptNotes = currentNotes.filter((n) => !noteBelongs(n, builderId, here.pieces));
  const keptTrains = currentTrains.filter((t) => here.train(t) !== builderId);

  const locked = new Set(
    current.manifest.layers.filter((layer) => layer.locked).map((layer) => layer.id),
  );
  const replaced: ReadonlyArray<Tagged> = [
    ...currentPlacements.filter((p) => here.record(p) === builderId),
    ...currentTrack.filter((t) => here.record(t) === builderId),
    ...currentNotes.filter((n) => noteBelongs(n, builderId, here.pieces)),
  ];
  const lockedLayer = replaced.find((record) => locked.has(record.layer ?? BASE_LAYER_ID));
  if (lockedLayer) {
    const layer = current.manifest.layers.find(
      (entry) => entry.id === (lockedLayer.layer ?? BASE_LAYER_ID),
    );
    throw new Error(`unlock the layer ${layer?.name ?? ""} before returning ${target.name}'s work`);
  }

  const remainingGroups = withAncestors([...keptPlacements, ...keptTrack], here.groups);
  const replacedGroups = withAncestors(replaced, here.groups);
  const groups = new Map<number, GroupRecordV2>(
    [...here.groups].filter(([id]) => remainingGroups.has(id) || !replacedGroups.has(id)),
  );

  const incomingPlacements = returned.shards.flatMap((shard) => shard.placements);
  const incomingTrack = worldTrack(returned.shards);
  const incomingNotes = worldNotes(returned.notes);
  const incomingGroups = new Map(there.groups);

  let looseTrackGroup: number | undefined;
  const needsTrackGroup = incomingTrack.some(
    (piece) => there.record(piece) === null && piece.group === undefined,
  );
  if (needsTrackGroup) {
    const existing = [...incomingGroups.values()].find(
      (group) =>
        group.owner === source &&
        source !== null &&
        group.name === target.name &&
        group.parent === undefined,
    );
    if (existing) looseTrackGroup = existing.id;
    else {
      looseTrackGroup = freeId(new Set(incomingGroups.keys()), 0, GROUP_ID_MAX);
      incomingGroups.set(looseTrackGroup, {
        id: looseTrackGroup,
        name: target.name,
        ...(source === null ? {} : { owner: source }),
      });
    }
  }
  for (const piece of incomingTrack) {
    if (there.record(piece) !== null || piece.group === undefined) continue;
    const root = ancestors(piece.group, incomingGroups).at(-1);
    if (root) incomingGroups.set(root.id, { ...root, owner: source ?? builderId });
  }

  const contributors = [...(current.manifest.contributors ?? [])];
  const foreignGroupOwner = (id: number): number => {
    const arriving = returned.manifest.contributors?.find((builder) => builder.id === id);
    if (!arriving) throw new Error(`the returned file names a missing builder ${id}`);
    const named = contributors.filter((builder) => builder.name === arriving.name);
    const known =
      named.find((builder) => builder.id === arriving.id) ??
      named.find((builder) => builder.color === arriving.color) ??
      named[0];
    if (known) return known.id;
    const added = {
      ...arriving,
      id: freeId(
        new Set(contributors.map((builder) => builder.id)),
        arriving.id,
        CONTRIBUTOR_ID_MAX,
      ),
    };
    contributors.push(added);
    return added.id;
  };

  const mappedGroups = new Map<number, number>();
  const usedIncoming = withAncestors(
    [
      ...incomingPlacements,
      ...incomingTrack.map((piece) =>
        piece.group === undefined && looseTrackGroup !== undefined
          ? { ...piece, group: looseTrackGroup }
          : piece,
      ),
    ],
    incomingGroups,
  );
  const mapGroup = (id: number): number => {
    const known = mappedGroups.get(id);
    if (known !== undefined) return known;
    const group = incomingGroups.get(id);
    if (!group) throw new Error(`the returned file names a missing group ${id}`);
    const parent = group.parent === undefined ? undefined : mapGroup(group.parent);
    const owner =
      group.owner !== undefined && group.owner !== source
        ? foreignGroupOwner(group.owner)
        : group.owner !== undefined || id === looseTrackGroup
          ? builderId
          : undefined;
    const candidate = (at: number): GroupRecordV2 => ({
      id: at,
      name: group.name,
      ...(parent === undefined ? {} : { parent }),
      ...(owner === undefined ? {} : { owner }),
    });
    const same = groups.get(id);
    if (same && canonicalJson(same) === canonicalJson(candidate(id))) {
      mappedGroups.set(id, id);
      return id;
    }
    const at = freeId(new Set(groups.keys()), id, GROUP_ID_MAX);
    groups.set(at, candidate(at));
    mappedGroups.set(id, at);
    return at;
  };
  for (const id of [...usedIncoming].toSorted((a, b) => a - b)) mapGroup(id);

  const layers: LayerRecordV2[] = [...current.manifest.layers];
  const mappedLayers = new Map<number, number>([[BASE_LAYER_ID, BASE_LAYER_ID]]);
  const mapLayer = (id: number | undefined): number | undefined => {
    if (id === undefined) return undefined;
    const known = mappedLayers.get(id);
    let at = known;
    if (at === undefined) {
      const layer = returned.manifest.layers.find((entry) => entry.id === id);
      if (!layer) throw new Error(`the returned file names a missing layer ${id}`);
      const same =
        layers.find(
          (entry) => entry.id === id && entry.name === layer.name && entry.kind === layer.kind,
        ) ?? layers.find((entry) => entry.name === layer.name && entry.kind === layer.kind);
      if (same) at = same.id;
      else {
        at = freeId(new Set(layers.map((entry) => entry.id)), id, LAYER_ID_MAX);
        layers.push({ ...layer, id: at });
      }
      mappedLayers.set(id, at);
    }
    return at === BASE_LAYER_ID ? undefined : at;
  };

  const retag = <T extends Tagged>(record: T, group: number | undefined = record.group): T => {
    const { group: _group, layer: _layer, ...base } = record;
    const layer = mapLayer(record.layer);
    return {
      ...base,
      ...(layer === undefined ? {} : { layer }),
      ...(group === undefined ? {} : { group: mapGroup(group) }),
    } as T;
  };

  const addedPlacements = incomingPlacements.map((placement) => ({
    ...retag(placement),
    owner: builderId,
  }));
  const addedTrack = incomingTrack.map((piece) => retag(piece, piece.group ?? looseTrackGroup));
  const addedNotes = incomingNotes.map((note) => {
    const layer = mapLayer(note.layer) ?? note.layer;
    return { ...note, layer, owner: builderId };
  });
  const addedTrains = (returned.manifest.consists ?? []).map((consist) => ({
    ...consist,
    owner: builderId,
  }));

  const returnedLocked = [...addedPlacements, ...addedTrack, ...addedNotes].find((record) =>
    locked.has(record.layer ?? BASE_LAYER_ID),
  );
  if (returnedLocked) {
    const layer = layers.find((entry) => entry.id === (returnedLocked.layer ?? BASE_LAYER_ID));
    throw new Error(`unlock the layer ${layer?.name ?? ""} before returning ${target.name}'s work`);
  }

  const keptModels = new Set(keptPlacements.map(modelKey));
  const duplicate = addedPlacements.find((placement) => keptModels.has(modelKey(placement)));
  if (duplicate) {
    throw new Error(
      `${duplicate.name ?? "a returned model"} is in the same place as another model in this world`,
    );
  }
  const keptPieces = new Set(keptTrack.map(trackKey));
  if (addedTrack.some((piece) => keptPieces.has(trackKey(piece)))) {
    throw new Error("returned track is in the same place as other track in this world");
  }

  const oldPieces = new Set([
    ...currentPlacements
      .filter((p) => here.record(p) === builderId)
      .map((p) => `model:${modelKey(p)}`),
    ...currentTrack.filter((t) => here.record(t) === builderId).map((t) => `track:${trackKey(t)}`),
  ]);
  const placements = [...keptPlacements, ...addedPlacements];
  const track = [...keptTrack, ...addedTrack];
  const consists = [...keptTrains, ...addedTrains];
  const finalPieces = new Set([
    ...placements.map((placement) => `model:${modelKey(placement)}`),
    ...track.map((piece) => `track:${trackKey(piece)}`),
  ]);
  const unsupported = keptTrains.find((train) => {
    const key = pieceKey(train.track);
    return oldPieces.has(key) && !finalPieces.has(key);
  });
  if (unsupported) {
    const owner = current.manifest.contributors?.find(
      (builder) => builder.id === here.train(unsupported),
    );
    const train = unsupported.name ?? "a train";
    throw new Error(
      `the returned file removes the track or model under ${owner ? `${owner.name}'s ` : ""}${train}; move that train first or keep its track or model`,
    );
  }
  const hereStations = stationsOf(current.stations);
  const thereStations = stationsOf(returned.stations);
  const keptStations = hereStations.stations.filter(
    (station) => !oldPieces.has(pieceKey(station.piece)),
  );
  const usedStationIds = new Set(keptStations.map((station) => station.id));
  const stationMap = new Map<number, number>();
  let nextStation = Math.max(hereStations.nextId, thereStations.nextId);
  const addedStations = thereStations.stations.map((station) => {
    const identical = keptStations.find(
      (existing) =>
        canonicalJson(without(existing, "id")) === canonicalJson(without(station, "id")),
    );
    if (identical) {
      stationMap.set(station.id, identical.id);
      return null;
    }
    const id = usedStationIds.has(station.id)
      ? Math.max(nextStation, ...usedStationIds) + 1
      : station.id;
    usedStationIds.add(id);
    nextStation = Math.max(nextStation, id + 1);
    stationMap.set(station.id, id);
    return { ...station, id };
  });

  const previousStations = new Map<number, number>(
    keptStations.map((station) => [station.id, station.id]),
  );
  const matched = new Set<number>();
  const replacedStations = hereStations.stations.filter((station) =>
    oldPieces.has(pieceKey(station.piece)),
  );
  for (const sameId of [true, false]) {
    for (const previous of replacedStations) {
      if (previousStations.has(previous.id)) continue;
      const found = thereStations.stations.find(
        (station) =>
          !matched.has(station.id) &&
          stationLocation(station) === stationLocation(previous) &&
          (!sameId || station.id === previous.id),
      );
      const mapped = found === undefined ? undefined : stationMap.get(found.id);
      if (found !== undefined && mapped !== undefined) {
        matched.add(found.id);
        previousStations.set(previous.id, mapped);
      }
    }
  }

  const keptTrainPieces = new Set(keptTrains.map((train) => pieceKey(train.track)));
  const addedTrainPieces = new Set(addedTrains.map((train) => pieceKey(train.track)));
  const routes: StationRouteV1[] = [];
  const replacedRoutes = new Map<string, StationRouteV1>();
  for (const route of hereStations.routes) {
    const key = pieceKey(route.train);
    if (!keptTrainPieces.has(key) && (oldPieces.has(key) || addedTrainPieces.has(key))) {
      replacedRoutes.set(key, route);
      continue;
    }
    const stops = route.stops.map((stop) => {
      const mapped = previousStations.get(stop);
      if (mapped === undefined) {
        throw new Error(
          "the returned file removes a station on another train's route; keep that station or change the route first",
        );
      }
      return mapped;
    });
    routes.push({ ...route, stops });
  }

  const outsideStations = new Set(keptStations.map((station) => station.id));
  const returnedRoutes = new Map(
    thereStations.routes.map((route) => [pieceKey(route.train), route] as const),
  );
  for (const key of new Set([...returnedRoutes.keys(), ...replacedRoutes.keys()])) {
    const returnedRoute = returnedRoutes.get(key);
    const previous = replacedRoutes.get(key);
    const incoming = (returnedRoute?.stops ?? []).flatMap((stop) => {
      const mapped = stationMap.get(stop);
      return mapped === undefined ? [] : [mapped];
    });
    const route = returnedRoute ?? previous;
    if (!route) continue;
    if (!returnedRoute && !addedTrainPieces.has(key)) continue;
    const stops: number[] = [];
    let next = 0;
    if (previous && previous.stops.some((stop) => outsideStations.has(stop))) {
      for (const stop of previous.stops) {
        if (outsideStations.has(stop)) stops.push(stop);
        else {
          const incomingStop = incoming[next++];
          if (incomingStop !== undefined) stops.push(incomingStop);
        }
      }
    }
    stops.push(...incoming.slice(next));
    if (stops.length > 0) routes.push({ ...route, stops });
  }
  const stations = [
    ...keptStations,
    ...addedStations.flatMap((station) => (station ? [station] : [])),
  ];

  const imports = new Map(current.imports.map((file) => [file.sha256, file]));
  for (const file of returned.imports) {
    if (!imports.has(file.sha256)) imports.set(file.sha256, file);
  }
  const returnedModels = returned.imports
    .filter((file) => file.sha256 !== returned.manifest.underlay?.image)
    .map((file) => file.sha256);
  const models = [...new Set([...(current.manifest.models ?? []), ...returnedModels])]
    .filter((sha256) => imports.has(sha256))
    .toSorted();
  const groupList = [...groups.values()].toSorted((a, b) => a.id - b.id);
  const base = without(
    without(without(worldHeader(current.manifest), "groups"), "consists"),
    "models",
  );
  const header = {
    ...base,
    layers,
    contributors,
    ...(groupList.length > 0 ? { groups: groupList } : {}),
    ...(consists.length > 0 ? { consists } : {}),
    ...(models.length > 0 ? { models } : {}),
  };
  const shards = worldShards(
    placements,
    track.map((piece, index) => ({ ...piece, index })),
  );
  const wanted = new Set(referencedImports(shards, consists, models));
  if (current.manifest.underlay) wanted.add(current.manifest.underlay.image);

  return assemble(
    header,
    placements,
    track,
    [...keptNotes, ...addedNotes],
    stationsFile(stations, routes, nextStation),
    current.credits,
    [...imports.values()].filter((file) => wanted.has(file.sha256)),
  );
}
