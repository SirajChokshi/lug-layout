import type { LatticePose } from "../connect/candidate-poses.ts";
import type { KernelRestFaces } from "../connect/kernel-rest-faces.ts";
import type { WalkReport, WalkSolver } from "./kernel-placement-walk.ts";
import {
  CHECK_ANSWER,
  type CheckOp,
  type KernelCheckQuery,
  type LayoutKernel,
  SOLVER_FAMILIES,
} from "../layout-kernel.ts";
import type { OverlapHit } from "../volume-index.ts";
import { SIXTEENTHS_PER_LDU } from "@brr/math";
import type { Footing, PlacementBody } from "./kernel-search-world.ts";
import type { IHoleWorld } from "./kernel-hole-world.ts";
import type { KernelBodyIndex } from "./kernel-body-index.ts";

export const FOOTINGS: ReadonlyArray<Footing> = [
  "mated",
  "table",
  "loose",
  "tips",
  "below-table",
  "nothing",
];
const PLUGIN_FAMILY = SOLVER_FAMILIES.length;
const BRIDGES: ReadonlySet<CheckOp> = new Set(["cursor", "verdict"]);

type CheckQuery = { -readonly [K in keyof KernelCheckQuery]: KernelCheckQuery[K] };

export class PlacementCheckAnswer {
  votes = 0;
  accepted = false;
  blocked = false;
  footing: Footing = "nothing";
  footedBy = 0;
  readonly hit: OverlapHit = {
    owner: 0,
    instance: 0,
    bottomLdu: 0,
    topLdu: 0,
    cellX: 0,
    cellZ: 0,
    candidateInstance: 0,
    candidateBottomLdu: 0,
    candidateTopLdu: 0,
  };
}

export function copyHit(from: OverlapHit, to: OverlapHit): void {
  to.owner = from.owner;
  to.instance = from.instance;
  to.candidateInstance = from.candidateInstance;
  to.bottomLdu = from.bottomLdu;
  to.topLdu = from.topLdu;
  to.cellX = from.cellX;
  to.cellZ = from.cellZ;
  to.candidateBottomLdu = from.candidateBottomLdu;
  to.candidateTopLdu = from.candidateTopLdu;
}

export function readHit(answer: Int32Array, at: number, hit: OverlapHit): void {
  hit.owner = answer[at] ?? 0;
  hit.instance = answer[at + 1] ?? 0;
  hit.bottomLdu = (answer[at + 2] ?? 0) / SIXTEENTHS_PER_LDU;
  hit.topLdu = (answer[at + 3] ?? 0) / SIXTEENTHS_PER_LDU;
  hit.cellX = answer[at + 4] ?? 0;
  hit.cellZ = answer[at + 5] ?? 0;
  hit.candidateInstance = answer[at + 6] ?? 0;
  hit.candidateBottomLdu = (answer[at + 7] ?? 0) / SIXTEENTHS_PER_LDU;
  hit.candidateTopLdu = (answer[at + 8] ?? 0) / SIXTEENTHS_PER_LDU;
}

export class KernelPlacementCheck {
  private readonly query: CheckQuery;

  constructor(
    private readonly kernel: LayoutKernel,
    private readonly solver: Pick<WalkSolver, "engine" | "familyMates" | "pluginVotes">,
    readonly bodies: Pick<KernelBodyIndex, "world" | "bodyKeyOf">,
    private readonly rests: Pick<KernelRestFaces, "index" | "keyOf">,
    private readonly holes: IHoleWorld,
    private readonly plugged: WalkReport,
  ) {
    this.query = {
      solver: 0,
      solverPart: 0,
      bodies: bodies.world,
      body: 0,
      rests: rests.index,
      restPart: 0,
      pose: { x: 0, z: 0, yPlates: 0, rot: 0 },
      tableYPlates: 0,
      moving: 0,
      pluginVotes: 0,
      pluginMates: plugged,
      pins: null,
    };
  }

  run(
    op: CheckOp,
    body: PlacementBody,
    pose: LatticePose,
    tableYPlates: number,
    moving: number,
    out: PlacementCheckAnswer,
  ): PlacementCheckAnswer {
    const { model } = body;
    const { handle, keys } = this.solver.engine;
    const query = this.query;
    query.solver = handle;
    query.solverPart = keys.keyOf(model);
    this.solver.familyMates(PLUGIN_FAMILY, model, pose, this.plugged);
    query.pluginVotes = this.solver.pluginVotes(model, pose);
    query.body = this.bodies.bodyKeyOf(body);
    query.restPart = this.rests.keyOf(body.volumes);
    query.pose = pose;
    query.tableYPlates = tableYPlates;
    query.moving = moving;
    query.pins = BRIDGES.has(op)
      ? this.holes.heldPins(model, pose, moving < 0 ? null : moving)
      : null;
    const answer = this.kernel.check(op, query);
    out.votes = answer[CHECK_ANSWER.votes] ?? 0;
    out.accepted = answer[CHECK_ANSWER.accepted] === 1;
    out.blocked = answer[CHECK_ANSWER.blocked] === 1;
    out.footing = FOOTINGS[answer[CHECK_ANSWER.footing] ?? 0] ?? "nothing";
    out.footedBy = answer[CHECK_ANSWER.footedBy] ?? 0;
    readHit(answer, CHECK_ANSWER.hit, out.hit);
    return out;
  }
}
