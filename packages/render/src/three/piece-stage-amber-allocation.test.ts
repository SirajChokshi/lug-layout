import {
  BufferGeometry,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  MeshBasicNodeMaterial,
} from "three/webgpu";
import { expect, it } from "vitest";
import { GHOST_PART_PLAIN, GHOST_PART_REFUSED, GHOST_PART_WARNED } from "../scene-backend.ts";
import { allocationWindows, missingMeasuringFlags } from "./heap-allocation.test-support.ts";
import { MESH_KIND_BODY, MESH_KIND_STUD, type MeshPage } from "./mesh-page.ts";
import {
  STAGE_AMBER_HIDDEN,
  STAGE_AMBER_SHOWN,
  writePieceStageAmber,
} from "./piece-stage-amber.ts";
import { ColorIndexedMesh } from "./plastic-materials.ts";
import { StudBasisTable } from "./stud-basis-table.ts";
import { StudMesh } from "./stud-mesh.ts";

const PIECES = 4;
const STUDS_PER_PIECE = 24;
const STUDS = PIECES * STUDS_PER_PIECE;
const TRANSLATION_FLOATS = 3;
const WINDOW_CALLS = 1_000;
const WARM_WINDOWS = 8;
const WINDOWS = 5;
const INTO_THE_WALL = [GHOST_PART_PLAIN, GHOST_PART_PLAIN, GHOST_PART_WARNED, GHOST_PART_REFUSED];
const SHORT_OF_THE_WALL = [GHOST_PART_PLAIN, GHOST_PART_WARNED, GHOST_PART_PLAIN, GHOST_PART_PLAIN];

function ghostMarks(pieces: ReadonlyArray<number>): Uint8Array {
  const marks = new Uint8Array(PIECES + STUDS);
  marks.set(pieces);
  pieces.forEach((mark, piece) => {
    const first = PIECES + piece * STUDS_PER_PIECE;
    marks.fill(mark, first, first + STUDS_PER_PIECE);
  });
  return marks;
}

function bodyAndStudRows(): MeshPage {
  return {
    kind: Uint8Array.of(MESH_KIND_BODY, MESH_KIND_STUD),
    shape: new Uint16Array(2),
    lookSlot: new Uint8Array(2),
    geometryIndex: new Uint16Array(2),
    start: Uint32Array.of(0, PIECES),
    nearCount: Uint32Array.of(PIECES, STUDS),
    shellCount: new Uint32Array(2),
    shellFromDetailed: new Uint8Array(2),
    shellAtFar: new Uint8Array(2),
    mirrored: new Uint8Array(2),
  };
}

function ghostHolder(): Group {
  const material = new MeshBasicNodeMaterial();
  const holder = new Group();
  holder.add(
    new ColorIndexedMesh(
      new BufferGeometry(),
      material,
      PIECES,
      new InstancedBufferAttribute(new Uint16Array(PIECES), 1),
    ),
    new StudMesh(
      new InstancedBufferGeometry(),
      material,
      new InstancedBufferAttribute(
        new Float32Array(STUDS * TRANSLATION_FLOATS),
        TRANSLATION_FLOATS,
      ),
      new InstancedBufferAttribute(new Uint32Array(STUDS), 1),
      new StudBasisTable(),
    ),
  );
  return holder;
}

function amberOf(pieces: ReadonlyArray<number>): ReadonlyArray<number> {
  return pieces.map((mark) =>
    mark === GHOST_PART_REFUSED ? STAGE_AMBER_HIDDEN : STAGE_AMBER_SHOWN,
  );
}

it("writes each ghost piece's past-the-stage amber, off for a refused piece and its studs and on for the rest, into the rows it keeps, allocating nothing in either generation once warm, in every measured window, with inlining off", () => {
  expect(missingMeasuringFlags()).toEqual([]);
  const holder = ghostHolder();
  const meshes = bodyAndStudRows();
  const intoTheWall = ghostMarks(INTO_THE_WALL);
  const shortOfTheWall = ghostMarks(SHORT_OF_THE_WALL);
  const rows: InstancedBufferAttribute[] = [];
  const shown = () => ({
    pieces: [...(rows[0]?.array.subarray(0, PIECES) ?? [])],
    firstStudOfEachPiece: Array.from(
      { length: PIECES },
      (_, piece) => rows[1]?.array[piece * STUDS_PER_PIECE] ?? Number.NaN,
    ),
    meshesRead: holder.children.map((mesh, row) => mesh.userData["pieceStageAmber"] === rows[row]),
  });
  writePieceStageAmber(holder, meshes, intoTheWall, rows);
  const wallShown = shown();
  writePieceStageAmber(holder, meshes, shortOfTheWall, rows);
  const shortShown = shown();
  let intoTheWallNext = true;
  const windows = allocationWindows(
    () => {
      writePieceStageAmber(holder, meshes, intoTheWallNext ? intoTheWall : shortOfTheWall, rows);
      intoTheWallNext = !intoTheWallNext;
    },
    { windowCalls: WINDOW_CALLS, warmWindows: WARM_WINDOWS, windows: WINDOWS },
  );

  expect({ wallShown, shortShown, windows }).toEqual({
    wallShown: {
      pieces: amberOf(INTO_THE_WALL),
      firstStudOfEachPiece: amberOf(INTO_THE_WALL),
      meshesRead: [true, true],
    },
    shortShown: {
      pieces: amberOf(SHORT_OF_THE_WALL),
      firstStudOfEachPiece: amberOf(SHORT_OF_THE_WALL),
      meshesRead: [true, true],
    },
    windows: Array.from({ length: WINDOWS }, () => ({ young: 0, old: 0, collections: 0 })),
  });
}, 120_000);
