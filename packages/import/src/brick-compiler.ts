import type { ModelCells, ModelStudCover, PartModelLattice, PartVehicle } from "@brr/catalog";
import { modelPartCells } from "@brr/catalog/model-part-cells";
import type { BakeFaces } from "./bake-faces.ts";
import type { LayoutFileInput } from "./layout-file.ts";
import {
  type AssembledFileText,
  type AuthoredIdentification,
  type ChosenFileText,
  type RecordedIdentification,
  type CompilerCompile,
  type CompilerLayoutFrames,
  type CompilerLayoutParts,
  type LayoutFramePiece,
  type BakeShard,
  COMPILER_PROTOCOL,
  CompilerError,
  type CompilerTrackGeometry,
  type CompilerWheelsetRides,
  type FileColor,
  type StudioRead,
  type CompilerBaked,
  type CompilerBakePhases,
  type KeptAuthored,
  type CompilerBlobs,
  type CompilerColor,
  type CompilerConnectorInputs,
  type CompilerEnvelope,
  type CompilerFlexibleDonors,
  type CompilerGlyphInputs,
  type CompilerLibraryDelta,
  type CompilerRecordDelta,
  type CompilerRequest,
  type CompilerVehicle,
  type CompilerVehicles,
  type ModelSection,
  type RidesHead,
  type RollingSurface,
  type OffGridInstance,
  type SeatRefusal,
  type TrackGeometryQuery,
} from "@brr/schema/bundle";
import type { BlueBrickRead, BlueBrickRelayed, BlueBrickRelayQuery } from "@brr/schema/bluebrick";
import { CompilerReplies } from "@brr/schema/compiler-replies";
import { COMPILER_WIRE } from "@brr/schema/compiler-wire";
import { ReasonError, type Reason } from "@brr/schema/outcome";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { CompilerReactor } from "./compiler-reactor.ts";

export type CompileLod = Extract<CompilerRequest, { op: "compile" }>["lod"];

export type LdrawHeader = ModelSection;

export interface LooseGeometry {
  readonly section: string;
  readonly triangles: number;
  readonly quads: number;
  readonly occurrences: number;
}

export interface InlinePart {
  readonly inline: string;
  readonly official: string;
}

export interface ModelLsynth {
  readonly labels: ReadonlyArray<string>;
  readonly colors: ReadonlyArray<number>;
  readonly unverified: ReadonlyArray<boolean>;
  readonly provenance: ReadonlyArray<ReadonlyArray<string>>;
  readonly instanceElement: Int32Array;
}

export interface ModelRead {
  readonly sections: ReadonlyArray<LdrawHeader>;
  readonly parts: ReadonlyArray<string>;
  readonly inlineParts: ReadonlyArray<InlinePart>;
  readonly looseGeometry: ReadonlyArray<LooseGeometry>;
  readonly damagedLines: ReadonlyArray<number>;
  readonly fileColors: ReadonlyArray<FileColor>;
  readonly instancePart: Uint32Array;
  readonly instanceColor: Uint32Array;
  readonly instanceTransform: Float64Array;
  readonly instanceSubmodel: Int32Array;
  readonly submodelParent: Int32Array;
  readonly submodelMatrix: Float64Array;
  readonly submodelNames: ReadonlyArray<string>;
  readonly lsynth: ModelLsynth;
  readonly authoredIdentification: AuthoredIdentification | null;
  readonly shape: string | null;
}

export interface ModelBakeOptions {
  readonly omrAuthoringIdentification?: boolean;
  readonly authoredPoseParts?: ReadonlyArray<string>;
  readonly keptAuthored?: KeptAuthored;
  readonly recordedIdentification?: RecordedIdentification;
}

export interface LibraryFiles {
  readonly key: string;
  readonly files: ReadonlyMap<string, string>;
  readonly absent: ReadonlySet<string>;
}

export interface RecordFiles {
  readonly key: string;
  readonly files: ReadonlyMap<string, Uint8Array>;
}

export interface CompileRequest {
  readonly lod: CompileLod;
  readonly studPrimitives: ReadonlyArray<string>;
  readonly unofficialAllowlist: ReadonlyArray<string>;
  readonly connectors: CompilerConnectorInputs;
  readonly parts: ReadonlyArray<string>;
  readonly model: string;
  readonly inlineChecks: ReadonlyArray<InlinePart>;
  readonly records?: boolean;
  readonly glyphs?: CompilerGlyphInputs;
}

type RawCompile = CompilerCompile;
type RawPartOutcome = RawCompile["parts"][number];
type RawInlineOutcome = RawCompile["inline"][number];

export type Failure = Omit<Extract<RawPartOutcome, { status: "failed" }>, "reference">;
export type FailureKind = Failure["kind"];
type Need = Omit<Extract<RawPartOutcome, { status: "need" }>, "reference">;

export type PartOutcome =
  | Exclude<RawPartOutcome, { status: "compiled" }>
  | (Omit<Extract<RawPartOutcome, { status: "compiled" }>, "glb" | "record" | "glyph"> & {
      readonly glb: Uint8Array;
      readonly record: Uint8Array | null;
      readonly glyph: Uint8Array | null;
    });

export type InlineOutcome = RawInlineOutcome;

export interface CompileOutput {
  readonly parts: ReadonlyArray<PartOutcome>;
  readonly inline: ReadonlyArray<InlineOutcome>;
  readonly weldEpsilonLdu: number;
}

export interface BakeInputs {
  readonly source: string;
  readonly drawn: Uint8Array;
  readonly piece?: Uint8Array;
  readonly studPrimitives: ReadonlyArray<string>;
  readonly unofficialAllowlist: ReadonlyArray<string>;
  readonly colors: ReadonlyArray<CompilerColor>;
  readonly tableDepthLdu: number;
  readonly vehicles: CompilerVehicles | null;
  readonly keepParts?: boolean;
  readonly omrAuthoringIdentification?: boolean;
  readonly authoredPoseParts?: ReadonlyArray<string>;
  readonly keptAuthored?: KeptAuthored;
  readonly recordedIdentification?: RecordedIdentification;
  readonly glyph?: boolean;
  readonly seatOffset?: readonly [number, number];
}

export interface VisibilityBakeRequest extends BakeInputs {
  readonly shard: BakeShard & { readonly visibilityOnly: true };
  readonly faces?: never;
}

export interface PlacementBakeRequest extends BakeInputs {
  readonly shard?: BakeShard & { readonly visibilityOnly: false };
  readonly faces: BakeFaces;
}

export type BakeRequest = VisibilityBakeRequest | PlacementBakeRequest;

export type BakePhases = CompilerBakePhases;

export type OriginFrame = NonNullable<CompilerBaked["originFrame"]>;

export interface BakedModel {
  readonly status: "baked";
  readonly recordedParts: number;
  readonly resumedParts: number;
  readonly phases: BakePhases;
  readonly lattice: PartModelLattice | null;
  readonly originFrame?: OriginFrame | null;
  readonly latticeIssue: string | null;
  readonly latticeReason: Reason | null;
  readonly seatRefusals: ReadonlyArray<SeatRefusal>;
  readonly offGridInstances?: ReadonlyArray<OffGridInstance>;
  readonly studCover: ModelStudCover;
  readonly cells: ModelCells | null;
  readonly vehicles: ReadonlyArray<PartVehicle>;
  readonly vehicleIssue: string | null;
  readonly savedVehicles?: ReadonlyArray<PartVehicle>;
  readonly savedVehicleIssue?: string | null;
  readonly glyph: Uint8Array | null;
  readonly glyphIssue: string | null;
  readonly keptAuthored: KeptAuthored | null;
}

interface BakeFailure {
  readonly status: "failed";
  readonly message: string;
}

export type BakeOutcome = BakedModel | Need | BakeFailure;

export interface BakeReply {
  readonly outcome: BakeOutcome;
  readonly reply: Uint8Array;
}

export type BakeNeedsRequest = Pick<
  BakeInputs,
  "source" | "drawn" | "studPrimitives" | "vehicles"
> & {
  readonly faces?: BakeFaces;
};

export type BakeNeeds =
  | { readonly status: "complete" }
  | (Need & { readonly optional?: ReadonlyArray<string> });

interface Response {
  readonly header: unknown;
  readonly body: Uint8Array;
}

type Range = readonly [number, number];

type Segments = Readonly<Record<string, Uint8Array>>;

function valueBytes(values: Uint16Array | Uint32Array | Int32Array | Float64Array): Uint8Array {
  return new Uint8Array(values.buffer, values.byteOffset, values.byteLength);
}

function faceSegments(faces: BakeFaces): Segments {
  const segment = COMPILER_WIRE.faceSegment;
  return {
    [segment.instanceParts]: valueBytes(faces.instanceParts),
    [segment.partStarts]: valueBytes(faces.partStarts),
    [segment.sixteenths]: valueBytes(faces.sixteenths),
    [segment.directions]: faces.directions,
    [segment.genders]: faces.genders,
    [segment.caps]: faces.caps,
    [segment.slides]: faces.slides,
    [segment.groups]: utf8.encode(JSON.stringify(faces.groups)),
    [segment.sectionStarts]: valueBytes(faces.sectionStarts),
    [segment.sectionCodes]: faces.sectionCodes,
    [segment.sectionSizes]: valueBytes(faces.sectionSizes),
    [segment.sectionLengths]: valueBytes(faces.sectionLengths),
    [segment.pieces]: valueBytes(faces.pieces),
  };
}

const UNMOVED: readonly [number, number] = [0, 0];
const HEADER_LENGTH_BYTES = COMPILER_WIRE.frame.headerLengthBytes;
const SEGMENT = COMPILER_WIRE.segment;
const BLOB = COMPILER_WIRE.blob;
const utf8 = new TextEncoder();

class RequestPayload {
  private readonly parts: Uint8Array[] = [];
  private length = 0;

  add(bytes: Uint8Array): Range {
    const range = [this.length, bytes.length] as const;
    this.parts.push(bytes);
    this.length += bytes.length;
    return range;
  }

  frame(header: CompilerEnvelope): Uint8Array {
    const json = utf8.encode(JSON.stringify(header));
    const request = new Uint8Array(HEADER_LENGTH_BYTES + json.length + this.length);
    new DataView(request.buffer).setUint32(0, json.length, true);
    request.set(json, HEADER_LENGTH_BYTES);
    let offset = HEADER_LENGTH_BYTES + json.length;
    for (const part of this.parts) {
      request.set(part, offset);
      offset += part.length;
    }
    return request;
  }
}

function framed(reply: Uint8Array): Response {
  const view = new DataView(reply.buffer, reply.byteOffset, reply.byteLength);
  const headerEnd = HEADER_LENGTH_BYTES + view.getUint32(0, true);
  const header: unknown = JSON.parse(
    new TextDecoder().decode(reply.subarray(HEADER_LENGTH_BYTES, headerEnd)),
  );
  return { header, body: reply.subarray(headerEnd) };
}

function answered(reply: Uint8Array): Response {
  const response = framed(reply);
  const error = decode(CompilerError, response.header);
  if (error.ok) {
    const { message, reason } = error.value;
    const text = `brick-compile: ${message}`;
    throw reason === undefined ? new Error(text) : new ReasonError(reason, text);
  }
  return response;
}

function bakeHeader(request: BakeRequest): CompilerRequest {
  const { drawn: _drawn, source: _source, faces, piece: _piece, ...rest } = request;
  const freeConnectors = faces?.freeConnectors ?? [];
  return {
    op: "bake",
    ...rest,
    ...(freeConnectors.length > 0
      ? {
          freeConnectors: freeConnectors.map((connector) => ({
            part: connector.part,
            male: connector.male,
            origin: [...connector.origin],
            axis: [...connector.axis],
            caps: connector.caps,
            slide: connector.slide,
            ...(connector.group === "" ? {} : { group: connector.group }),
            sections: connector.sections.map((section) => ({ ...section })),
          })),
        }
      : {}),
  };
}

function bakeSegments(request: BakeRequest): Segments {
  return {
    [SEGMENT.source]: utf8.encode(request.source),
    [SEGMENT.drawn]: request.drawn,
    ...(request.piece === undefined ? {} : { [SEGMENT.piece]: request.piece }),
    ...(request.faces === undefined ? {} : faceSegments(request.faces)),
  };
}

export function bakeIdentity(
  request: BakeRequest,
  library: LibraryFiles,
  records: RecordFiles | null,
  flexibleDonors: CompilerFlexibleDonors | null = null,
): Uint8Array {
  const payload = new RequestPayload();
  const segments: Record<string, Range> = {};
  for (const [name, bytes] of Object.entries(bakeSegments(request))) {
    segments[name] = payload.add(bytes);
  }
  return payload.frame({
    request: bakeHeader(request),
    segments,
    ...(flexibleDonors === null ? {} : { flexibleDonors }),
    library: { key: library.key, files: [], absent: [] },
    ...(records === null
      ? {}
      : {
          records: {
            key: records.key,
            files: [],
            references: [...records.files.keys()].toSorted(),
          },
        }),
  });
}

export function storedBake(reply: Uint8Array): BakedModel | null {
  try {
    const { header, body } = framed(reply);
    const outcome = decode(CompilerReplies.bake, header);
    return outcome.ok && outcome.value.status === "baked" ? bakedModel(outcome.value, body) : null;
  } catch {
    return null;
  }
}

function bytesOf(body: Uint8Array, blobs: CompilerBlobs, name: string): ArrayBuffer {
  const range = blobs[name];
  if (!range) throw new Error(`brick-compile response has no ${name} blob`);
  const [offset, length] = range;
  return body.slice(offset, offset + length).buffer;
}

function indices(all: Uint32Array, [start, count]: Range): Uint32Array {
  return all.slice(start, start + count);
}

function vehicleOf(
  vehicle: CompilerVehicle,
  body: Uint32Array,
  bogieInstances: Uint32Array,
): PartVehicle {
  return {
    ...vehicle,
    body: indices(body, vehicle.body),
    bogies: vehicle.bogies.map((bogie) => ({
      ...bogie,
      instances: indices(bogieInstances, bogie.instances),
    })),
  };
}

function bakedVehicles(header: CompilerBaked, body: Uint8Array): ReadonlyArray<PartVehicle> {
  const { vehicles, blobs } = header;
  if (vehicles === undefined) return [];
  const vehicleBody = new Uint32Array(bytesOf(body, blobs, BLOB.vehicleBody));
  const bogieInstances = new Uint32Array(bytesOf(body, blobs, BLOB.bogieInstances));
  return vehicles.map((vehicle) => vehicleOf(vehicle, vehicleBody, bogieInstances));
}

function bakedModel(header: CompilerBaked, body: Uint8Array): BakedModel {
  const { blobs, cover, lattice } = header;
  const cells = cover.cells;
  return {
    status: "baked",
    recordedParts: header.recordedParts,
    resumedParts: header.resumedParts,
    phases: header.phases,
    lattice:
      lattice === null
        ? null
        : {
            phaseX: lattice.phase[0],
            phaseZ: lattice.phase[1],
            aabbMin: lattice.aabb.min,
            aabbMax: lattice.aabb.max,
            framed: lattice.framed === true,
            seatOffset: lattice.seatOffset ?? UNMOVED,
          },
    originFrame: header.originFrame ?? null,
    latticeIssue: header.latticeIssue ?? null,
    latticeReason: header.latticeReason ?? null,
    seatRefusals: header.seatRefusals ?? [],
    offGridInstances: header.offGridInstances ?? [],
    keptAuthored: header.keptAuthored ?? null,
    studCover: {
      studs: cover.studs,
      covered: cover.coveredStuds,
      visibleBits: new Uint32Array(bytesOf(body, blobs, BLOB.visibleBits)),
    },
    cells:
      cells === null
        ? null
        : {
            originX: cells.origin[0],
            originZ: cells.origin[1],
            width: cells.size[0],
            depth: cells.size[1],
            restY: cells.bottomY,
            footprint: new Uint32Array(bytesOf(body, blobs, BLOB.footprint)),
            flat: new Uint32Array(bytesOf(body, blobs, BLOB.flat)),
            unenclosed: new Uint32Array(bytesOf(body, blobs, BLOB.unenclosed)),
            columnBottom: new Int16Array(bytesOf(body, blobs, BLOB.columnBottom)),
            columnTop: new Int16Array(bytesOf(body, blobs, BLOB.columnTop)),
            footing: {
              instance: new Uint32Array(bytesOf(body, blobs, BLOB.footingInstance)),
              cell: new Uint32Array(bytesOf(body, blobs, BLOB.footingCell)),
            },
            partCells: modelPartCells(
              new Uint32Array(bytesOf(body, blobs, BLOB.partCell)),
              new Uint32Array(bytesOf(body, blobs, BLOB.partInstance)),
              new Int32Array(bytesOf(body, blobs, BLOB.partBoxes)),
              cells.size[0] * cells.size[1],
              "the imported model",
              {
                vertices: new Float32Array(bytesOf(body, blobs, BLOB.partSurfaceVertices)),
                indices: new Uint32Array(bytesOf(body, blobs, BLOB.partSurfaceIndices)),
                meshes: new Uint32Array(bytesOf(body, blobs, BLOB.partSurfaceMeshes)),
                instanceMesh: new Uint32Array(bytesOf(body, blobs, BLOB.partSurfaceInstanceMesh)),
                instanceMatrix: new Float32Array(
                  bytesOf(body, blobs, BLOB.partSurfaceInstanceMatrix),
                ),
                width: cells.size[0],
              },
              new Int32Array(bytesOf(body, blobs, BLOB.partAims)),
            ),
            fieldStuds: cells.fieldStuds,
            ...(header.unseatable === undefined ? {} : { unseatable: header.unseatable }),
          },
    vehicles: bakedVehicles(header, body),
    vehicleIssue: header.vehicleIssue ?? null,
    ...(header.savedVehicles === undefined
      ? {}
      : {
          savedVehicles: bakedVehicles({ ...header, vehicles: header.savedVehicles }, body),
          savedVehicleIssue: header.savedVehicleIssue ?? null,
        }),
    glyph:
      header.glyph === undefined
        ? null
        : body.slice(header.glyph[0], header.glyph[0] + header.glyph[1]),
    glyphIssue: header.glyphIssue ?? null,
  };
}

interface LibraryDelta {
  readonly header: CompilerLibraryDelta;
  readonly files: ReadonlyArray<string>;
  readonly absent: ReadonlyArray<string>;
}

export class BrickCompiler {
  private readonly reactor: CompilerReactor;
  private libraryKey = "";
  private libraryGeneration = 0;
  private readonly sentFiles = new Set<string>();
  private readonly sentAbsent = new Set<string>();
  private recordKey = "";
  private recordGeneration = 0;
  private readonly sentRecords = new Set<string>();
  private flexibleDonors: CompilerFlexibleDonors | null = null;

  useFlexibleDonors(donors: CompilerFlexibleDonors | null): void {
    this.flexibleDonors = donors;
  }

  donorTable(): CompilerFlexibleDonors | null {
    return this.flexibleDonors;
  }

  constructor(module: WebAssembly.Module) {
    this.reactor = new CompilerReactor(module);
    if (this.reactor.protocol !== COMPILER_PROTOCOL) {
      throw new Error(
        `brick-compile speaks protocol ${this.reactor.protocol}, but this app speaks protocol ${COMPILER_PROTOCOL}`,
      );
    }
  }

  private call(
    request: CompilerRequest,
    segments: Segments,
    library: LibraryFiles | null = null,
    records: RecordFiles | null = null,
  ): Response {
    return this.exchange(request, segments, library, records).response;
  }

  private exchange(
    request: CompilerRequest,
    segments: Segments,
    library: LibraryFiles | null,
    records: RecordFiles | null,
  ): { readonly reply: Uint8Array; readonly response: Response } {
    const payload = new RequestPayload();
    const ranges: Record<string, Range> = {};
    for (const [name, bytes] of Object.entries(segments)) ranges[name] = payload.add(bytes);
    const delta = library === null ? null : this.libraryDelta(library, payload);
    const shelved = records === null ? null : this.recordDelta(records, payload);
    if (records !== null) this.sentRecords.clear();
    const reply = this.reactor.call(
      payload.frame({
        request,
        segments: ranges,
        ...(this.flexibleDonors === null ? {} : { flexibleDonors: this.flexibleDonors }),
        ...(delta === null ? {} : { library: delta.header }),
        ...(shelved === null ? {} : { records: shelved.header }),
      }),
    );
    const response = answered(reply);
    for (const path of delta?.files ?? []) {
      if (!(path.startsWith("parts/brr-model-track-") && path.endsWith(".dat"))) {
        this.sentFiles.add(path);
      }
    }
    for (const path of delta?.absent ?? []) this.sentAbsent.add(path);
    for (const reference of records?.files.keys() ?? []) this.sentRecords.add(reference);
    return { reply, response };
  }

  private recordDelta(
    records: RecordFiles,
    payload: RequestPayload,
  ): { readonly header: CompilerRecordDelta } {
    if (records.key !== this.recordKey || this.reactor.generation !== this.recordGeneration) {
      this.recordKey = records.key;
      this.recordGeneration = this.reactor.generation;
      this.sentRecords.clear();
    }
    const files: Array<CompilerRecordDelta["files"][number]> = [];
    for (const [reference, bytes] of records.files) {
      if (this.sentRecords.has(reference)) continue;
      files.push({ reference, bytes: payload.add(bytes) });
    }
    return { header: { key: records.key, files, references: [...records.files.keys()] } };
  }

  private libraryDelta(library: LibraryFiles, payload: RequestPayload): LibraryDelta {
    if (library.key !== this.libraryKey || this.reactor.generation !== this.libraryGeneration) {
      this.libraryKey = library.key;
      this.libraryGeneration = this.reactor.generation;
      this.sentFiles.clear();
      this.sentAbsent.clear();
    }
    const entries: Array<CompilerLibraryDelta["files"][number]> = [];
    const files: string[] = [];
    for (const [path, text] of library.files) {
      if (this.sentFiles.has(path)) continue;
      entries.push({ path, bytes: payload.add(utf8.encode(text)) });
      files.push(path);
    }
    const absent = [...library.absent].filter((path) => !this.sentAbsent.has(path));
    return { header: { key: library.key, files: entries, absent }, files, absent };
  }

  readModel(source: string, options: ModelBakeOptions = {}): ModelRead {
    const { header, body } = this.call(
      {
        op: "readModel",
        omrAuthoringIdentification: options.omrAuthoringIdentification ?? false,
        authoredPoseParts: options.authoredPoseParts ?? [],
        ...(options.keptAuthored === undefined ? {} : { keptAuthored: options.keptAuthored }),
        ...(options.recordedIdentification === undefined
          ? {}
          : { recordedIdentification: options.recordedIdentification }),
      },
      { [SEGMENT.source]: utf8.encode(source) },
    );
    const read = decodedOrThrow(
      decode(CompilerReplies.readModel, header),
      "brick-compile readModel",
    );
    return {
      sections: read.sections,
      parts: read.parts,
      inlineParts: read.inlineParts,
      looseGeometry: read.looseGeometry,
      damagedLines: read.damagedLines,
      fileColors: read.fileColors,
      instancePart: new Uint32Array(bytesOf(body, read.blobs, BLOB.instancePart)),
      instanceColor: new Uint32Array(bytesOf(body, read.blobs, BLOB.instanceColor)),
      instanceTransform: new Float64Array(bytesOf(body, read.blobs, BLOB.instanceTransform)),
      instanceSubmodel: new Int32Array(bytesOf(body, read.blobs, BLOB.instanceSubmodel)),
      submodelParent: new Int32Array(bytesOf(body, read.blobs, BLOB.submodelParent)),
      submodelMatrix: new Float64Array(bytesOf(body, read.blobs, BLOB.submodelMatrix)),
      submodelNames: read.submodelNames,
      lsynth: {
        labels: read.lsynth.map((group) => group.label),
        colors: read.lsynth.map((group) => group.color),
        unverified: read.lsynth.map((group) => group.unverified ?? false),
        provenance: read.lsynth.map((group) => group.provenance ?? []),
        instanceElement: new Int32Array(bytesOf(body, read.blobs, BLOB.instanceLsynth)),
      },
      authoredIdentification: read.authoredIdentification ?? null,
      shape: read.shape,
    };
  }

  writeLayout(layout: LayoutFileInput): string {
    const { header } = this.call(
      { op: "writeLayout" },
      { [SEGMENT.source]: utf8.encode(JSON.stringify(layout)) },
    );
    return decodedOrThrow(decode(CompilerReplies.writeLayout, header), "brick-compile writeLayout")
      .text;
  }

  layoutParts(fileName: string, text: string): Omit<CompilerLayoutParts, "status"> {
    const { header } = this.call(
      { op: "layoutParts", fileName },
      { [SEGMENT.source]: utf8.encode(text) },
    );
    return decodedOrThrow(decode(CompilerReplies.layoutParts, header), "brick-compile layoutParts");
  }

  readStudio(io: Uint8Array): StudioRead {
    const { header } = this.call({ op: "readStudio" }, { [SEGMENT.io]: io });
    return decodedOrThrow(decode(CompilerReplies.readStudio, header), "brick-compile readStudio");
  }

  assemblePartFiles(files: ReadonlyArray<ChosenFileText>): ReadonlyArray<AssembledFileText> {
    const { header } = this.call({ op: "assemblePartFiles", files: [...files] }, {});
    return decodedOrThrow(
      decode(CompilerReplies.assemblePartFiles, header),
      "brick-compile assemblePartFiles",
    ).files;
  }

  wheelsetRides(
    surfaces: ReadonlyArray<RollingSurface>,
    heads: ReadonlyArray<RidesHead>,
  ): CompilerWheelsetRides["wheelsets"] {
    const { header } = this.call({ op: "wheelsetRides", surfaces, heads }, {});
    return decodedOrThrow(
      decode(CompilerReplies.wheelsetRides, header),
      "brick-compile wheelsetRides",
    ).wheelsets;
  }

  trackGeometry(
    query: TrackGeometryQuery,
    library: LibraryFiles,
    records: RecordFiles | null = null,
  ): CompilerTrackGeometry {
    const { header } = this.call({ op: "trackGeometry", query }, {}, library, records);
    return decodedOrThrow(
      decode(CompilerReplies.trackGeometry, header),
      "brick-compile trackGeometry",
    );
  }

  readBlueBrick(bbm: Uint8Array): BlueBrickRead {
    const { header } = this.call({ op: "readBlueBrick" }, { [SEGMENT.bbm]: bbm });
    return decodedOrThrow(
      decode(CompilerReplies.readBlueBrick, header),
      "brick-compile readBlueBrick",
    );
  }

  relayBlueBrick(bbm: Uint8Array, query: BlueBrickRelayQuery): BlueBrickRelayed {
    const { header } = this.call({ op: "relayBlueBrick", query }, { [SEGMENT.bbm]: bbm });
    return decodedOrThrow(
      decode(CompilerReplies.relayBlueBrick, header),
      "brick-compile relayBlueBrick",
    );
  }

  layoutFrames(pieces: ReadonlyArray<LayoutFramePiece>): CompilerLayoutFrames["layout"] {
    const { header } = this.call({ op: "layoutFrames", pieces: [...pieces] }, {});
    return decodedOrThrow(
      decode(CompilerReplies.layoutFrames, header),
      "brick-compile layoutFrames",
    ).layout;
  }

  compile(request: CompileRequest, library: LibraryFiles): CompileOutput {
    const { model, ...rest } = request;
    const { header, body } = this.call(
      { op: "compile", ...rest },
      { [SEGMENT.source]: utf8.encode(model) },
      library,
    );
    const output = decodedOrThrow(decode(CompilerReplies.compile, header), "brick-compile compile");
    const slice = ([offset, length]: Range): Uint8Array => body.slice(offset, offset + length);
    return {
      weldEpsilonLdu: output.weldEpsilonLdu,
      inline: output.inline,
      parts: output.parts.map((outcome): PartOutcome => {
        if (outcome.status !== "compiled") return outcome;
        return {
          ...outcome,
          glb: slice(outcome.glb),
          record: outcome.record === null ? null : slice(outcome.record),
          glyph: outcome.glyph === null ? null : slice(outcome.glyph),
        };
      }),
    };
  }

  bakeNeeds(
    request: BakeNeedsRequest,
    library: LibraryFiles,
    records: RecordFiles | null = null,
  ): BakeNeeds {
    const { header } = this.call(
      { op: "bakeNeeds", studPrimitives: request.studPrimitives, vehicles: request.vehicles },
      {
        [SEGMENT.source]: utf8.encode(request.source),
        [SEGMENT.drawn]: request.drawn,
        ...(request.faces === undefined ? {} : faceSegments(request.faces)),
      },
      library,
      records,
    );
    return decodedOrThrow(decode(CompilerReplies.bakeNeeds, header), "brick-compile bakeNeeds");
  }

  bake(
    request: BakeRequest,
    library: LibraryFiles,
    records: RecordFiles | null = null,
  ): BakeOutcome {
    return this.bakeWithReply(request, library, records).outcome;
  }

  bakeWithReply(
    request: BakeRequest,
    library: LibraryFiles,
    records: RecordFiles | null = null,
  ): BakeReply {
    const { reply, response } = this.exchange(
      bakeHeader(request),
      bakeSegments(request),
      library,
      records,
    );
    const outcome = decodedOrThrow(
      decode(CompilerReplies.bake, response.header),
      "brick-compile bake",
    );
    return {
      outcome: outcome.status === "baked" ? bakedModel(outcome, response.body) : outcome,
      reply,
    };
  }
}
