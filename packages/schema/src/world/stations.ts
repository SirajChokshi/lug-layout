import * as v from "valibot";
import { decode, type Decoded } from "../decode/index.ts";
import { canonicalJson, Count, SafeInteger, STATIONS_FORMAT, strictMessage } from "./fields.ts";
import { ConsistPieceV1, PlacementRecordV1 } from "./v1.ts";

export const STATIONS_SCHEMA_VERSION = 1;
export const STATION_DIRECTIONS = ["forward", "backward"] as const;
export const STATION_STOP_SIDES = ["left", "right", "both"] as const;
export const STATION_DWELL_TICKS_MAX = 60 * 60;

export const StationRecordV1 = v.strictObject(
  {
    id: Count,
    piece: ConsistPieceV1,
    route: Count,
    direction: v.picklist(STATION_DIRECTIONS),
    offsetSixteenths: Count,
    stopSide: v.picklist(STATION_STOP_SIDES),
    dwellTicks: v.pipe(
      SafeInteger,
      v.minValue(1, "must be at least 1 tick"),
      v.maxValue(STATION_DWELL_TICKS_MAX, `must be at most ${STATION_DWELL_TICKS_MAX} ticks`),
    ),
  },
  strictMessage,
);
export type StationRecordV1 = v.InferOutput<typeof StationRecordV1>;

export const StationRouteV1 = v.strictObject(
  {
    train: ConsistPieceV1,
    stops: v.pipe(v.array(Count), v.minLength(1, "is empty: a route needs a stop")),
  },
  strictMessage,
);
export type StationRouteV1 = v.InferOutput<typeof StationRouteV1>;

export const SignalRecordV1 = v.strictObject(
  {
    ...PlacementRecordV1.entries,
    offGrid: v.exactOptional(
      v.pipe(
        v.tuple([v.pipe(v.number(), v.finite()), v.pipe(v.number(), v.finite())]),
        v.readonly(),
      ),
    ),
    state: v.picklist(["stop", "go"]),
  },
  strictMessage,
);
export type SignalRecordV1 = v.InferOutput<typeof SignalRecordV1>;

export const StationsFileV1 = v.pipe(
  v.strictObject(
    {
      format: v.literal(STATIONS_FORMAT, `must be "${STATIONS_FORMAT}"`),
      schemaVersion: v.literal(STATIONS_SCHEMA_VERSION, `must be ${STATIONS_SCHEMA_VERSION}`),
      nextId: v.exactOptional(Count),
      stations: v.array(StationRecordV1),
      routes: v.exactOptional(v.array(StationRouteV1)),
      signals: v.exactOptional(v.array(SignalRecordV1)),
    },
    strictMessage,
  ),
  v.forward(
    v.partialCheck([["stations"]], (file) => uniqueIds(file.stations), "must list each id once"),
    ["stations"],
  ),
  v.forward(
    v.partialCheck(
      [["nextId"], ["stations"]],
      (file) =>
        file.nextId === undefined ||
        file.stations.every((station) => station.id < (file.nextId ?? 0)),
      "must be past every station id",
    ),
    ["nextId"],
  ),
  v.forward(
    v.partialCheck(
      [["stations"], ["routes"]],
      (file) => routesNameStations(file.stations, file.routes ?? []),
      "must name only stations this file lists",
    ),
    ["routes"],
  ),
);
export type StationsFileV1 = v.InferOutput<typeof StationsFileV1>;

function uniqueIds(stations: ReadonlyArray<StationRecordV1>): boolean {
  return new Set(stations.map((station) => station.id)).size === stations.length;
}

function routesNameStations(
  stations: ReadonlyArray<StationRecordV1>,
  routes: ReadonlyArray<StationRouteV1>,
): boolean {
  const ids = new Set(stations.map((station) => station.id));
  return routes.every((route) => route.stops.every((stop) => ids.has(stop)));
}

const StationsVersion = v.looseObject({
  format: v.literal(STATIONS_FORMAT),
  schemaVersion: v.pipe(SafeInteger, v.minValue(1)),
});

export interface NewerStationsFile {
  readonly keptStations: string;
  readonly schemaVersion: number;
}

export type StoredStations = StationsFileV1 | NewerStationsFile;

export function isNewerStations(
  stations: StoredStations | null | undefined,
): stations is NewerStationsFile {
  return stations !== null && stations !== undefined && "keptStations" in stations;
}

export function readStationsFile(
  value: unknown,
  path: string,
  text?: string,
): Decoded<StoredStations> {
  const version = decode(StationsVersion, value, path);
  if (version.ok && version.value.schemaVersion > STATIONS_SCHEMA_VERSION) {
    return {
      ok: true,
      value: {
        keptStations: text ?? JSON.stringify(value),
        schemaVersion: version.value.schemaVersion,
      },
    };
  }
  return decode(StationsFileV1, value, path);
}

export function stationsText(stations: StoredStations): string {
  return isNewerStations(stations) ? stations.keptStations : canonicalJson(stations);
}

export function stationsFile(
  stations: ReadonlyArray<StationRecordV1>,
  routes: ReadonlyArray<StationRouteV1>,
  nextId: number,
  signals: ReadonlyArray<SignalRecordV1> = [],
): StationsFileV1 | null {
  if (stations.length === 0 && nextId === 0 && signals.length === 0) return null;
  return {
    format: STATIONS_FORMAT,
    schemaVersion: STATIONS_SCHEMA_VERSION,
    nextId,
    stations: [...stations],
    ...(routes.length > 0 ? { routes: [...routes] } : {}),
    ...(signals.length > 0 ? { signals: [...signals] } : {}),
  };
}
