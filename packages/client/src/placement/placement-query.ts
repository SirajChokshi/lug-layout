import type { IPlacementSearch } from "../layout/layout-placement-search.ts";
import {
  placementChoice,
  type LatticePose,
  MateReport,
  type ModelConnectors,
  type OverlapHit,
  type PlacementBody,
  type PlacementChoice,
  type PlacementWindow,
  SETTLED_AT_ONCE,
} from "@brr/domain";
import { CORE_REMEDY, SIXTEENTHS_OF_A_TURN, type Reason, type Remedy } from "@brr/schema/outcome";
import { PLATE_LDU } from "@brr/math";
import { CursorPick, RESTS_ON_TABLE_Y_PLATES } from "../edit/cursor-pick.ts";
import type { Placeable } from "../edit/placeable.ts";
import {
  NO_BRIDGES,
  type AssistNeighbourhood,
  type HoverBridgeCount,
  type HoverMateCount,
  type HoverRefusalHit,
  type MagnetOffset,
  type PlacedModelView,
  type PlacementHover,
  type PlacementMode,
  type TrackMissed,
  type SeamShortfall,
  type TrackMixed,
} from "../edit/placement-hover.ts";
import { hitReason, type Unsupported } from "../edit/placement-hover-view.ts";
import { isLayoutPending } from "../layout/layout-link.ts";
import { searchWindow, type GestureInput } from "./gesture-input.ts";

export type Connected = PlacementBody;

export interface HeldItem {
  readonly kind: "item";
  readonly placeable: Placeable;
  readonly connected: Connected;
  readonly mode: PlacementMode;
}

export interface MovedGroup {
  readonly kind: "group";
  readonly placeable: Placeable;
  readonly connected: Connected;
  readonly mode: PlacementMode;
  readonly withheld: ReadonlySet<number>;
  readonly movingPieces: ReadonlySet<number>;
}

export type PlacementSubject = HeldItem | MovedGroup;

export interface LiftOffer {
  readonly pose: LatticePose;
  readonly lifts: ReadonlyArray<PlacedModelView>;
  readonly withheld: Reason | null;
  readonly refills: number;
  readonly waits: boolean;
  readonly clear: boolean;
}

export interface GroupVerdict<Group> {
  readonly pose: LatticePose;
  readonly refusal: string | null;
  readonly lifts: ReadonlyArray<PlacedModelView>;
  readonly refills: number;
  readonly waits: boolean;
  readonly group: Group;
}

export interface KeptJoints {
  readonly connectorJoints: number;
  readonly trackJoins: number;
}

export interface TrackJoinCount {
  trackEnds: number;
  trackJoins: number;
}

export interface ModelInsertion {
  readonly pose: LatticePose;
  readonly replaces: number;
  readonly joins: number;
  readonly refusal: Reason | null;
}

export interface PlacementHost<Group> {
  revision(): number;
  mateCounts(
    report: MateReport,
    held: ModelConnectors,
    connected?: Connected,
    pose?: LatticePose,
  ): ReadonlyArray<HoverMateCount>;
  slantedJoints(held: Connected, pose: LatticePose): number;
  bridgeCounts(connected: Connected, pose: LatticePose): ReadonlyArray<HoverBridgeCount>;
  refusalHit(overlap: OverlapHit, held: Placeable): HoverRefusalHit | null;
  liftable(overlap: OverlapHit): boolean;
  heldPoseRefusal(placeable: Placeable, pose: LatticePose): Reason | null;
  unseatableRefusal(placeable: Placeable, pose: LatticePose): Reason | null;
  levelRefusal(placeable: Placeable, pose: LatticePose): Reason | null;
  heldPoseWaits(): boolean;
  restsOn(connected: Connected, pose: LatticePose): ReadonlyArray<PlacedModelView>;
  unsupported(choice: PlacementChoice): Unsupported | null;
  trackJoins(placeable: Placeable, pose: LatticePose, out: TrackJoinCount): void;
  trackMiss(placeable: Placeable, pose: LatticePose): TrackMissed | null;
  trackEnds(placeable: Placeable): number;
  seam(
    connected: Connected,
    pose: LatticePose,
    except: number | null,
  ): ReadonlyArray<SeamShortfall>;
  mixedRails(placeable: Placeable, pose: LatticePose): TrackMixed | null;
  trackJoinPose(
    placeable: Placeable,
    connected: Connected,
    cursor: LatticePose,
    yPlates: number,
    kept: KeptJoints,
  ): LatticePose | null;
  modelInsertion(
    placeable: Placeable,
    connected: Connected,
    cursor: LatticePose,
    yPlates: number,
  ): ModelInsertion | null;
  lift(
    placeable: Placeable,
    connected: Connected,
    window: PlacementWindow,
    pose: LatticePose,
  ): LiftOffer;
  groupAt(pose: LatticePose): GroupVerdict<Group>;
  carryGroup(subject: MovedGroup | null): void;
  groupBridges(subject: MovedGroup, group: Group): ReadonlyArray<HoverBridgeCount>;
  withoutLaid<T>(pieces: ReadonlySet<number>, during: () => T): T;
  liftBase(placeable: Placeable): number;
  neighbourhood(): AssistNeighbourhood;
  showGhost(pose: LatticePose): void;
}

export type QueryPhase = "idle" | "aiming" | "held" | "held-due" | "turn-next" | "turn";
export type QuerySlice = "pointer" | "frame" | "between" | "commit" | "click";
export type QueryFrameOutcome = "quiet" | "published" | "restart";
type HeldStage = "provisional" | "held" | "final";
type TurnMates = Pick<PlacementHover, "turnMates" | "turnJoints" | "turnRot">;

const SLICE_MS = 6;
const FRAME_BUDGET_MS = 14;
const UNIT_ALLOWANCE_MS = 2;
const MIN_FRAME_SLICE_MS = 3;
const NEXT_TURN = 1;
const EVERY_TURN = 4;
const SIXTEENTHS_PER_QUARTER_TURN = SIXTEENTHS_OF_A_TURN / EVERY_TURN;
const NO_MATES: ReadonlyArray<HoverMateCount> = [];
const NO_LIFTS: ReadonlyArray<PlacedModelView> = [];
const NO_TURN_MATES: TurnMates = { turnMates: NO_MATES, turnJoints: 0, turnRot: 0 };
const NO_SEAM_SHORTFALLS: ReadonlyArray<SeamShortfall> = [];
const NOTHING_WITHHELD: ReadonlySet<number> = new Set();

function seamJoined(seam: ReadonlyArray<SeamShortfall>): number {
  let joined = 0;
  for (let k = 0; k < seam.length; k++) joined += seam[k]?.endsJoined ?? 0;
  return joined;
}

function withheldOf(subject: PlacementSubject): ReadonlySet<number> {
  return subject.kind === "group" ? subject.withheld : NOTHING_WITHHELD;
}

class HoverCell {
  private placeable: Placeable | null = null;
  private withheld: ReadonlySet<number> = NOTHING_WITHHELD;
  private x = 0;
  private z = 0;
  private yPlates = 0;
  private rot = 0;
  private mode: PlacementMode = "assist";
  private radiusLdu = 0;
  private revision = -1;

  holds(
    subject: PlacementSubject,
    pick: CursorPick,
    search: Pick<IPlacementSearch, "revision">,
  ): boolean {
    return this.holdsAt(subject.placeable, withheldOf(subject), subject.mode, pick, search);
  }

  holdsAt(
    placeable: Placeable,
    withheld: ReadonlySet<number>,
    mode: PlacementMode,
    pick: CursorPick,
    search: Pick<IPlacementSearch, "revision">,
  ): boolean {
    return (
      placeable === this.placeable &&
      withheld === this.withheld &&
      pick.x === this.x &&
      pick.z === this.z &&
      pick.yPlates === this.yPlates &&
      pick.rot === this.rot &&
      mode === this.mode &&
      pick.radiusLdu === this.radiusLdu &&
      search.revision() === this.revision
    );
  }

  keep(
    subject: PlacementSubject,
    pick: CursorPick,
    search: Pick<IPlacementSearch, "revision">,
  ): void {
    this.placeable = subject.placeable;
    this.withheld = withheldOf(subject);
    this.x = pick.x;
    this.z = pick.z;
    this.yPlates = pick.yPlates;
    this.rot = pick.rot;
    this.mode = subject.mode;
    this.radiusLdu = pick.radiusLdu;
    this.revision = search.revision();
  }

  forget(): void {
    this.placeable = null;
  }
}

function frameSliceDeadlineMs(frameStartMs: number): number {
  const sliceStartMs = performance.now();
  const left = FRAME_BUDGET_MS - UNIT_ALLOWANCE_MS - (sliceStartMs - frameStartMs);
  return sliceStartMs + Math.min(SLICE_MS, Math.max(MIN_FRAME_SLICE_MS, left));
}

function sliceDeadlineMs(slice: QuerySlice, startedMs: number): number {
  switch (slice) {
    case "pointer":
    case "between":
      return startedMs + SLICE_MS;
    case "frame":
      return frameSliceDeadlineMs(startedMs);
    case "commit":
    case "click":
      return Number.POSITIVE_INFINITY;
    default: {
      const unhandled: never = slice;
      throw new Error(`unhandled query slice ${String(unhandled)}`);
    }
  }
}

function magnetOffset(cursor: CursorPick, pose: LatticePose): MagnetOffset {
  const dxLdu = pose.x - cursor.x;
  const dzLdu = pose.z - cursor.z;
  const dyPlates = pose.yPlates - cursor.yPlates;
  const dyLdu = dyPlates * PLATE_LDU;
  return { dxLdu, dzLdu, dyPlates, distanceLdu: Math.hypot(dxLdu, dzLdu, dyLdu) };
}

function atCursor(cursor: CursorPick, pose: LatticePose): boolean {
  return (
    cursor.x === pose.x &&
    cursor.z === pose.z &&
    cursor.yPlates === pose.yPlates &&
    cursor.rot === pose.rot
  );
}

export class PlacementQuery<Group> {
  private phase: QueryPhase = "idle";
  private publishedInSlice = false;
  private provisionalDue = false;
  private provisionalAtMs = 0;
  private ticket = SETTLED_AT_ONCE;
  private subject: PlacementSubject | null = null;
  private readonly window = new CursorPick();
  private readonly pick = new CursorPick();
  private readonly chosen = { x: 0, z: 0, yPlates: 0, rot: 0 };
  private readonly choice = placementChoice();
  private readonly turnChoice = placementChoice();
  private readonly atPick = placementChoice();
  private readonly mates = new MateReport();
  private readonly offeredTrack: TrackJoinCount = { trackEnds: 0, trackJoins: 0 };
  private readonly joinedTrack: TrackJoinCount = { trackEnds: 0, trackJoins: 0 };
  private readonly kept = { connectorJoints: 0, trackJoins: 0 };
  private readonly cell = new HoverCell();
  private sliceSinceFrame = false;
  private lastPublishMs = 0;
  private revision = -1;
  private shown: PlacementHover | null = null;
  private shownGroup: Group | null = null;
  private groupFinal = false;
  private shownReason: Reason | null = null;
  private shownShapesWait = false;
  private shownYPlates = RESTS_ON_TABLE_Y_PLATES;
  private snapRot = 0;

  constructor(
    private readonly search: IPlacementSearch,
    private readonly host: PlacementHost<Group>,
  ) {}

  get placement(): PlacementHover | null {
    return this.shown;
  }

  get group(): Group | null {
    return this.shownGroup;
  }

  get reason(): Reason | null {
    return this.shownReason;
  }

  get waitsOnShapes(): boolean {
    return this.shown !== null && this.shownShapesWait;
  }

  get yPlates(): number {
    return this.shownYPlates;
  }

  get searching(): boolean {
    return !this.idle();
  }

  get awaitsPublish(): boolean {
    return this.phase === "aiming" || this.phase === "held" || this.phase === "held-due";
  }

  get unpublished(): boolean {
    return this.waitingForPublish;
  }

  get groupSettled(): boolean {
    return this.shownGroup !== null && this.groupFinal;
  }

  get awaitsFirstPublish(): boolean {
    return this.provisionalDue && this.awaitsPublish && this.shown !== null;
  }

  get snapTurn(): number | null {
    const shown = this.shown;
    return shown !== null && shown.turnSettled && shown.turnBlocksSnap ? this.snapRot : null;
  }

  holds(placeable: Placeable, pick: CursorPick, mode: PlacementMode): boolean {
    return (
      this.shown !== null &&
      !this.shownShapesWait &&
      this.cell.holdsAt(placeable, NOTHING_WITHHELD, mode, pick, this.host)
    );
  }

  bridgesSettled(): void {
    this.cell.forget();
  }

  trainsChanged(): void {
    this.cell.forget();
  }

  propose(subject: PlacementSubject, input: GestureInput, startedMs: number): void {
    const window = this.window;
    searchWindow(input, window);
    if (this.shown && !this.shownShapesWait && this.cell.holds(subject, window, this.host)) {
      return;
    }
    this.drop();
    this.waitingForPublish = true;
    this.groupFinal = false;
    if (this.search.deferred()) {
      this.forgotten = true;
      this.shownReason = null;
    }
    this.pick.copy(window);
    this.subject = subject;
    this.phase = "aiming";
    this.cell.keep(subject, window, this.host);
    this.revision = this.host.revision();
    this.sliceSinceFrame = true;
    this.provisionalDue = true;
    this.provisionalAtMs = startedMs + SLICE_MS;
    this.resume(startedMs, "pointer");
  }

  frame(startMs: number): QueryFrameOutcome {
    const sliced = this.sliceSinceFrame;
    this.sliceSinceFrame = false;
    if (sliced || this.idle()) return "quiet";
    if (this.resume(startMs, "frame")) return "published";
    return this.idle() ? "restart" : "quiet";
  }

  between(startMs: number): QueryFrameOutcome {
    if (this.idle()) return "quiet";
    if (this.resume(startMs, "between")) return "published";
    return this.idle() ? "restart" : "quiet";
  }

  commit(): void {
    const { subject } = this;
    const seeking = this.phase === "aiming" || this.phase === "held" || this.phase === "held-due";
    const now = performance.now();
    if (this.resume(now, "commit")) return;
    if (!seeking || subject === null || !this.idle()) return;
    this.subject = subject;
    this.phase = "aiming";
    this.cell.keep(subject, this.pick, this.host);
    this.revision = this.host.revision();
    this.resume(now, "commit");
  }

  private resume(startedMs: number, slice: QuerySlice): boolean {
    const subject = this.subject;
    if (!subject) return false;
    this.publishedInSlice = false;
    this.stopped = false;
    try {
      if (this.phase === "aiming") {
        const ticket = this.begin(subject, this.choice);
        this.ticket = ticket;
        this.phase = "held";
      }
      const published = this.continue(startedMs, slice);
      if (published || !this.provisionalDue || this.phase !== "held") return published;
      if (this.ticket !== SETTLED_AT_ONCE && this.search.deferred()) return false;
      if (!this.provisionalShows(slice)) return false;
      this.publish(subject, "provisional");
      this.provisionalDue = false;
      return false;
    } catch (error) {
      if (!isLayoutPending(error)) throw error;
      this.stopped = true;
      return this.publishedInSlice;
    }
  }

  private provisionalShows(slice: QuerySlice): boolean {
    if (slice === "frame" || slice === "commit") return true;
    return performance.now() >= this.provisionalAtMs;
  }

  commitWithTurns(): void {
    this.resume(performance.now(), "click");
  }

  cancel(): void {
    this.drop();
    this.shown = null;
    this.shownGroup = null;
    this.groupFinal = false;
    this.shownReason = null;
  }

  get unanswered(): boolean {
    return this.forgotten || (this.searching && this.shown === null);
  }

  private forgotten = false;
  private waitingForPublish = false;
  private stopped = false;

  get stoppedForAnswer(): boolean {
    return this.stopped;
  }

  forget(): void {
    this.forgotten = true;
    this.drop();
    this.cell.forget();
    this.shownReason = null;
  }

  leave(): void {
    this.drop();
    this.cell.forget();
    this.shown = null;
    this.shownGroup = null;
    this.groupFinal = false;
  }

  private idle(): boolean {
    return this.phase === "idle";
  }

  private withoutWithheld<T>(subject: PlacementSubject, during: () => T): T {
    if (subject.kind !== "group") return during();
    const { withheld, movingPieces } = subject;
    this.host.carryGroup(subject);
    try {
      return this.host.withoutLaid(movingPieces, () =>
        withheld.size === 0 ? during() : this.search.withdrawn(withheld, during),
      );
    } finally {
      this.host.carryGroup(null);
    }
  }

  private begin(subject: PlacementSubject, out: ReturnType<typeof placementChoice>): number {
    const item = subject.kind === "item";
    this.search.planHover(
      subject.connected,
      item ? this.host.liftBase(subject.placeable) : 0,
      item,
      item,
    );
    try {
      return this.withoutWithheld(subject, () =>
        this.search.begin(subject.connected, this.pick, RESTS_ON_TABLE_Y_PLATES, null, out),
      );
    } finally {
      this.search.planHover(null, 0, false, false);
    }
  }

  private continue(startedMs: number, slice: QuerySlice): boolean {
    const subject = this.subject;
    if (!subject) return false;
    const deadline = sliceDeadlineMs(slice, startedMs);
    let published = false;
    if (this.phase === "held") {
      if (!this.advance(subject, deadline)) return false;
      this.phase = "held-due";
      if (
        slice === "frame" &&
        performance.now() - startedMs + this.lastPublishMs > FRAME_BUDGET_MS
      ) {
        return false;
      }
    }
    if (this.phase === "held-due") {
      if (this.host.revision() !== this.revision) {
        if (this.shown !== null && this.shown.settled) this.forgotten = false;
        this.drop();
        this.cell.forget();
        return false;
      }
      if (subject.kind === "group") {
        this.publish(subject, "final");
        this.drop();
        return true;
      }
      if (this.choice.accepted && this.choice.votes > 0) {
        this.publish(subject, "final");
        if (this.shownReason === null) {
          this.drop();
          return true;
        }
      } else {
        this.publish(subject, "held");
      }
      this.phase = "turn-next";
      published = true;
    }
    if (slice === "commit") return published;
    if (this.phase === "turn-next") {
      if (performance.now() >= deadline) return published;
      this.pick.turns = EVERY_TURN;
      this.pick.firstTurn = NEXT_TURN;
      const ticket = this.begin(subject, this.turnChoice);
      this.ticket = ticket;
      this.phase = "turn";
    }
    if (!this.advance(subject, deadline)) return published;
    this.settleTurn();
    return true;
  }

  private settleTurn(): void {
    const subject = this.subject;
    const connected = subject?.connected;
    const turned = this.turnChoice;
    this.snapRot = turned.rot;
    const held = this.shown;
    if (!held || !connected || !subject) {
      this.drop();
      return;
    }
    const turnFits = subject.kind === "item" && this.turnFits(subject.placeable, held);
    const turnBlocksSnap = turnFits && turned.votes > 0;
    const mates = turnBlocksSnap ? this.turnMates(connected) : NO_TURN_MATES;
    this.drop();
    if (turnFits && !turnBlocksSnap && !held.accepted) this.offerTurn();
    this.shown = { ...held, turnBlocksSnap, ...mates, turnSettled: true };
    this.forgotten = false;
  }

  private turnFits(placeable: Placeable, held: PlacementHover): boolean {
    const turned = this.turnChoice;
    if (!turned.accepted || turned.rot === this.pick.rot) return false;
    if (held.accepted && turned.votes === 0) return false;
    const pose = { x: turned.x, z: turned.z, yPlates: turned.yPlates, rot: turned.rot };
    return this.host.heldPoseRefusal(placeable, pose) === null;
  }

  private offerTurn(): void {
    const reason = this.shownReason;
    if (reason === null) return;
    const quarterTurns =
      (((this.turnChoice.rot - this.pick.rot) % EVERY_TURN) + EVERY_TURN) % EVERY_TURN;
    const turn: Remedy = {
      code: CORE_REMEDY.turn,
      subjects: [],
      turn: quarterTurns * SIXTEENTHS_PER_QUARTER_TURN,
    };
    this.shownReason = { ...reason, remedies: [...(reason.remedies ?? []), turn] };
  }

  private advance(subject: PlacementSubject, deadlineMs: number): boolean {
    if (this.ticket === SETTLED_AT_ONCE) return true;
    const ticket = this.ticket;
    const step = this.withoutWithheld(subject, () => this.search.advance(ticket, deadlineMs));
    switch (step) {
      case "running":
        return false;
      case "settled":
        this.ticket = SETTLED_AT_ONCE;
        return true;
      case "stale":
        this.ticket = SETTLED_AT_ONCE;
        if (this.phase === "turn" && this.shown !== null) this.forgotten = false;
        this.drop();
        this.cell.forget();
        return false;
      default: {
        const unhandled: never = step;
        throw new Error(`unhandled search step ${String(unhandled)}`);
      }
    }
  }

  private drop(): void {
    if (this.ticket !== SETTLED_AT_ONCE) this.search.cancel();
    this.ticket = SETTLED_AT_ONCE;
    this.phase = "idle";
    this.subject = null;
    this.provisionalDue = false;
    this.stopped = false;
  }

  private turnMates(connected: Connected): TurnMates {
    const turned = this.turnChoice;
    this.search.evaluate(
      connected.model,
      { x: turned.x, z: turned.z, yPlates: turned.yPlates, rot: turned.rot },
      this.mates,
    );
    return {
      turnMates: this.host.mateCounts(this.mates, connected.model),
      turnJoints: this.mates.jointCount,
      turnRot: turned.rot,
    };
  }

  private publish(subject: PlacementSubject, stage: HeldStage): void {
    switch (subject.kind) {
      case "item":
        this.publishItem(subject, stage);
        break;
      case "group":
        this.publishGroup(subject, stage);
        break;
      default: {
        const unhandled: never = subject;
        throw new Error(`unhandled placement subject ${String(unhandled)}`);
      }
    }
    this.publishedInSlice = true;
    if (stage !== "provisional") this.waitingForPublish = false;
  }

  private publishItem(subject: HeldItem, stage: HeldStage): void {
    const startedMs = performance.now();
    const moved = this.show(subject, stage, this.choice);
    if (moved && !moved.accepted && !this.shownShapesWait) {
      this.search.check(subject.connected, this.pick, RESTS_ON_TABLE_Y_PLATES, this.atPick);
      this.show(subject, stage, this.atPick);
    }
    if (this.shown) this.host.showGhost(this.shown.pose);
    this.lastPublishMs = performance.now() - startedMs;
  }

  private show(
    { placeable, connected, mode }: HeldItem,
    stage: HeldStage,
    choice: PlacementChoice,
  ): PlacementHover | null {
    const chosen = this.chosen;
    chosen.x = choice.x;
    chosen.z = choice.z;
    chosen.yPlates = choice.yPlates;
    chosen.rot = choice.rot;
    const liftable = !choice.accepted && this.host.liftable(choice.overlap);
    const offer =
      liftable && stage !== "provisional"
        ? this.host.lift(placeable, connected, this.pick, chosen)
        : null;
    const lifts = offer?.lifts ?? NO_LIFTS;
    const lifting = lifts.length > 0;
    const fits = lifting || offer?.clear === true;
    const hit = choice.accepted || fits ? null : this.host.refusalHit(choice.overlap, placeable);
    const shownPose = offer && fits ? offer.pose : chosen;
    const offered = {
      x: shownPose.x,
      z: shownPose.z,
      yPlates: shownPose.yPlates,
      rot: shownPose.rot,
    };
    this.search.evaluate(connected.model, offered, this.mates);
    const offeredBlocked = choice.accepted ? this.host.heldPoseRefusal(placeable, offered) : null;
    const offeredWaits = offeredBlocked !== null && this.host.heldPoseWaits();
    const offeredTrack = this.offeredTrack;
    this.host.trackJoins(placeable, offered, offeredTrack);
    const kept = this.kept;
    kept.connectorJoints = this.mates.jointCount - offeredTrack.trackJoins;
    kept.trackJoins = choice.accepted && offeredBlocked === null ? offeredTrack.trackJoins : 0;
    const joining =
      fits ||
      stage === "provisional" ||
      mode !== "assist" ||
      kept.trackJoins >= offeredTrack.trackEnds
        ? null
        : this.host.trackJoinPose(placeable, connected, this.pick, offered.yPlates, kept);
    const inserted =
      joining || fits || stage === "provisional"
        ? null
        : this.host.modelInsertion(placeable, connected, this.pick, offered.yPlates);
    const pose = joining ?? inserted?.pose ?? offered;
    const track = joining || inserted ? this.joinedTrack : offeredTrack;
    if (joining || inserted) {
      this.search.evaluate(connected.model, pose, this.mates);
      this.host.trackJoins(placeable, pose, track);
    }
    if (inserted && inserted.refusal === null) {
      track.trackJoins = Math.min(inserted.joins, track.trackEnds);
    }
    const magnet = magnetOffset(this.pick, pose);
    const mates = this.host.mateCounts(this.mates, connected.model, connected, pose);
    const joints = this.mates.jointCount + this.host.slantedJoints(connected, pose);
    const levelled =
      joining || inserted
        ? null
        : hit === null || fits
          ? this.host.levelRefusal(placeable, pose)
          : null;
    const blocked = joining ? null : inserted ? inserted.refusal : (offeredBlocked ?? levelled);
    const seam = this.host.seam(connected, pose, null);
    const shapesWait = (joining === null && offeredWaits) || (fits && offer?.waits === true);
    this.shownShapesWait = shapesWait;
    this.shownYPlates = pose.yPlates;
    this.shownGroup = null;
    const shown: PlacementHover = {
      pose,
      accepted:
        joining !== null ||
        (inserted !== null && inserted.refusal === null) ||
        (inserted === null && (fits || choice.accepted) && blocked === null),
      hit: joining || inserted || fits || blocked !== null ? null : hit,
      mates,
      joints,
      bridges: this.host.bridgeCounts(connected, pose),
      lifted: pose.yPlates > RESTS_ON_TABLE_Y_PLATES,
      restsOn: this.host.restsOn(connected, pose),
      lifts,
      refills: lifting && offer && offer.refills > 0 ? offer.refills : undefined,
      ...(inserted && inserted.refusal === null ? { replacesTrack: inserted.replaces } : null),
      turnBlocksSnap: false,
      ...NO_TURN_MATES,
      mode,
      magnetised: magnet.distanceLdu > 0,
      magnet,
      assistNeighbourhood: this.host.neighbourhood(),
      settled: stage !== "provisional" && !shapesWait,
      turnSettled: stage === "final" && !shapesWait,
      trackEnds: track.trackEnds,
      trackJoins: track.trackJoins,
      ...(track.trackJoins < track.trackEnds ? this.host.trackMiss(placeable, pose) : null),
      ...(seam.length > 0 ? { seam } : null),
      ...(track.trackJoins > 0 ? this.host.mixedRails(placeable, pose) : null),
    };
    this.shown = shown;
    this.forgotten = false;
    const unseated =
      joining || fits || inserted || choice.accepted || joints > 0
        ? null
        : (this.host.unseatableRefusal(placeable, pose) ??
          this.host.unseatableRefusal(placeable, this.pick));
    this.shownReason =
      joining || (fits && blocked === null)
        ? null
        : inserted
          ? inserted.refusal
          : levelled !== null && !shapesWait
            ? levelled
            : (unseated ?? this.reasonOf(choice, blocked, hit, offer?.withheld ?? null));
    return shown.magnetised ? shown : null;
  }

  private publishGroup(subject: MovedGroup, stage: HeldStage): void {
    const { connected, mode } = subject;
    const startedMs = performance.now();
    const choice = this.choice;
    const cursor = this.pick;
    const chosen = { x: choice.x, z: choice.z, yPlates: choice.yPlates, rot: choice.rot };
    let verdict = this.host.groupAt(chosen);
    if (verdict.refusal !== null && !atCursor(cursor, chosen)) {
      verdict = this.host.groupAt({
        x: cursor.x,
        z: cursor.z,
        yPlates: cursor.yPlates,
        rot: cursor.rot,
      });
    }
    const { pose } = verdict;
    const magnet = magnetOffset(cursor, pose);
    this.withoutWithheld(subject, () => this.search.evaluate(connected.model, pose, this.mates));
    const mates = this.host.mateCounts(this.mates, connected.model, connected, pose);
    const joints = this.mates.jointCount + this.host.slantedJoints(connected, pose);
    const restsOn = this.withoutWithheld(subject, () => this.host.restsOn(connected, pose));
    const seam = this.movedSeam(subject, pose);
    const settled = stage !== "provisional" && !verdict.waits;
    this.shownShapesWait = verdict.waits;
    this.shownYPlates = pose.yPlates;
    this.shownGroup = verdict.group;
    this.groupFinal = stage !== "provisional";
    this.forgotten = false;
    this.shown = {
      pose,
      accepted: verdict.refusal === null,
      hit: null,
      mates,
      joints,
      bridges:
        verdict.refusal === null ? this.host.groupBridges(subject, verdict.group) : NO_BRIDGES,
      lifted: pose.yPlates > RESTS_ON_TABLE_Y_PLATES,
      restsOn,
      lifts: verdict.lifts,
      refills: verdict.refills > 0 ? verdict.refills : undefined,
      turnBlocksSnap: false,
      ...NO_TURN_MATES,
      mode,
      magnetised: magnet.distanceLdu > 0,
      magnet,
      assistNeighbourhood: this.host.neighbourhood(),
      settled,
      turnSettled: settled,
      trackEnds: seam.length > 0 ? this.host.trackEnds(subject.placeable) : 0,
      trackJoins: seamJoined(seam),
      ...(seam.length > 0 ? { seam } : null),
    };
    this.shownReason = null;
    this.host.showGhost(pose);
    this.lastPublishMs = performance.now() - startedMs;
  }

  private movedSeam(subject: MovedGroup, pose: LatticePose): ReadonlyArray<SeamShortfall> {
    if (subject.withheld.size !== 1) return NO_SEAM_SHORTFALLS;
    const [moved = null] = subject.withheld;
    return this.withoutWithheld(subject, () => this.host.seam(subject.connected, pose, moved));
  }

  private reasonOf(
    choice: PlacementChoice,
    blocked: Reason | null,
    hit: HoverRefusalHit | null,
    liftWithheld: Reason | null,
  ): Reason | null {
    if (choice.accepted) return blocked;
    return liftWithheld ?? hitReason(hit, choice.yPlates, this.host.unsupported(choice));
  }
}
