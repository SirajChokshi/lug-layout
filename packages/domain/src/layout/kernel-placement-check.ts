import type { LatticePose } from "../connect/candidate-poses.ts";
import type { KernelRestFaces } from "../connect/kernel-rest-faces.ts";
import type { WalkReport, WalkSolver } from "./kernel-placement-walk.ts";
import {
  BLOCKERS_ANSWER,
  CHECK_ANSWER,
  type CheckOp,
  type KernelCheckQuery,
  type LayoutKernel,
  SOLVER_FAMILIES,
} from "../layout-kernel.ts";
import type { OverlapHit } from "../volume-index.ts";
import { SIXTEENTHS_PER_LDU } from "@brr/math";
import type { Footing, PlacementBody, WorldModel } from "./kernel-search-world.ts";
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
const NO_PLACEMENT = -1;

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

export class FoundBlockers {
  count = 0;
  standsWithout = false;
  private hits = new Int32Array(0);

  take(answer: Int32Array): this {
    const { hits, hitWords } = BLOCKERS_ANSWER;
    this.count = answer[BLOCKERS_ANSWER.count] ?? 0;
    this.standsWithout = answer[BLOCKERS_ANSWER.standsWithout] === 1;
    const words = this.count * hitWords;
    if (this.hits.length < words) this.hits = new Int32Array(words * 2);
    for (let k = 0; k < words; k++) this.hits[k] = answer[hits + k] ?? 0;
    return this;
  }

  throughFirstTrack(placed: ReadonlyArray<{ readonly model: WorldModel } | undefined>): this {
    for (let k = 0; k < this.count; k++) {
      const model = placed[this.ownerAt(k)]?.model;
      if (!model || (model.trackEndCount === 0 && model.trackPieces.count === 0)) continue;
      this.count = k + 1;
      this.standsWithout = false;
    }
    return this;
  }

  ownerAt(k: number): number {
    return this.hits[k * BLOCKERS_ANSWER.hitWords] ?? NO_PLACEMENT;
  }

  hitAt(k: number, out: OverlapHit): void {
    readHit(this.hits, k * BLOCKERS_ANSWER.hitWords, out);
  }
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
    const query = this.aim(body, pose, tableYPlates, moving);
    query.pins = BRIDGES.has(op)
      ? this.holes.heldPins(body.model, pose, moving < 0 ? null : moving)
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

  blockers(
    body: PlacementBody,
    pose: LatticePose,
    tableYPlates: number,
    out: FoundBlockers,
  ): FoundBlockers {
    const query = this.aim(body, pose, tableYPlates, NO_PLACEMENT);
    query.pins = null;
    return out.take(this.kernel.blockers(query));
  }

  private aim(
    body: PlacementBody,
    pose: LatticePose,
    tableYPlates: number,
    moving: number,
  ): CheckQuery {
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
    return query;
  }
}
