import {
  CHECK_ANSWER,
  SOLVER_FAMILIES,
  type CheckOp,
  type ConnectionSolver,
  type KernelCheckQuery,
  type KernelRestFaces,
  type LatticePose,
  type LayoutKernel,
  type MateReport,
  type OverlapHit,
} from "@brr/domain";
import { SIXTEENTHS_PER_LDU } from "@brr/math";
import type { Footing, PlacementBody } from "../connect/placement-search.ts";
import type { IHoleWorld } from "../edit/hole-pins.ts";
import type { KernelBodyIndex } from "./kernel-body-index.ts";

const FOOTINGS: ReadonlyArray<Footing> = [
  "mated",
  "table",
  "loose",
  "tips",
  "below-table",
  "nothing",
];
const PLUGIN_FAMILY = SOLVER_FAMILIES.length;
const COUNTS_VOTES: ReadonlySet<CheckOp> = new Set([
  "cursor",
  "cursor-support",
  "verdict",
  "overlap",
]);
const BRIDGES: ReadonlySet<CheckOp> = new Set(["cursor", "cursor-support", "verdict", "support"]);

type CheckQuery = { -readonly [K in keyof KernelCheckQuery]: KernelCheckQuery[K] };

export class PlacementCheckAnswer {
  votes = 0;
  accepted = false;
  blocked = false;
  footing: Footing = "nothing";
  footedBy = 0;
  support = 0;
  joints = 0;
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

export class KernelPlacementCheck {
  private readonly query: CheckQuery;

  constructor(
    private readonly kernel: LayoutKernel,
    private readonly solver: ConnectionSolver,
    readonly bodies: KernelBodyIndex,
    private readonly rests: KernelRestFaces,
    private readonly holes: IHoleWorld,
    private readonly plugged: MateReport,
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
    query.pluginVotes = COUNTS_VOTES.has(op) ? this.solver.pluginVotes(model, pose) : 0;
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
    out.support = answer[CHECK_ANSWER.support] ?? 0;
    out.joints = answer[CHECK_ANSWER.joints] ?? 0;
    const at = CHECK_ANSWER.hit;
    const hit = out.hit;
    hit.owner = answer[at] ?? 0;
    hit.instance = answer[at + 1] ?? 0;
    hit.bottomLdu = (answer[at + 2] ?? 0) / SIXTEENTHS_PER_LDU;
    hit.topLdu = (answer[at + 3] ?? 0) / SIXTEENTHS_PER_LDU;
    hit.cellX = answer[at + 4] ?? 0;
    hit.cellZ = answer[at + 5] ?? 0;
    hit.candidateInstance = answer[at + 6] ?? 0;
    hit.candidateBottomLdu = (answer[at + 7] ?? 0) / SIXTEENTHS_PER_LDU;
    hit.candidateTopLdu = (answer[at + 8] ?? 0) / SIXTEENTHS_PER_LDU;
    return out;
  }
}
