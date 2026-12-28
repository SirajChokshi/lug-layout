import {
  continuingMove,
  runMoves,
  type DrawingKit,
  type KernelJoinTarget,
  type TrackMove,
  type TrackPieceDef,
  type TrackRun,
} from "@brr/domain";
import {
  HALF_TURN_16,
  STUD_LDU,
  normalizeHeading16,
  planeHypot,
  pose16Equals,
  rotateZeta16,
  subtractZeta16,
  zeta16ToStuds,
  type PlaneStuds,
  type Pose16,
} from "@brr/math";
import type { TrackRefusal } from "./track-drag.ts";
import { TRACK_REASON, type TrackBlock } from "./track-reasons.ts";

export type ExtensionTurn = "straight" | "left" | "right";
type PreferredKind = ExtensionTurn | "piece";

export interface PieceFit {
  readonly joins: number | null;
  readonly blocked: TrackBlock | null;
}

export type ExtensionChoice =
  | ({ readonly kind: PreferredKind; readonly moves: readonly [TrackMove] } & PieceFit)
  | {
      readonly kind: "join";
      readonly moves: ReadonlyArray<TrackMove>;
      readonly joins: number;
      readonly blocked: null;
    }
  | {
      readonly kind: "descent";
      readonly moves: ReadonlyArray<TrackMove>;
      readonly joins: number | null;
      readonly blocked: TrackBlock | null;
      readonly rises: Int8Array;
    };

export type ExtensionJoin =
  | { readonly kind: "exact"; readonly run: TrackRun }
  | {
      readonly kind: "refused";
      readonly refusal: TrackRefusal;
      readonly blocked: TrackBlock | null;
    };

type SingleChoice = Extract<ExtensionChoice, { readonly kind: PreferredKind }>;
type TurnChoice = SingleChoice & { readonly kind: ExtensionTurn };

export interface ExtensionSite {
  readonly kit: DrawingKit;
  readonly graphSettling: boolean;
  endPoses(): ReadonlyArray<Pose16>;
  joinTargets(
    ends: ReadonlyArray<Pose16>,
    from: number | null,
  ): ReadonlyArray<ReadonlyArray<KernelJoinTarget>>;
  endMayJoin(end: number): boolean;
  endStands(end: Pose16): boolean;
  joinedEnd(from: number, move: TrackMove): number | null;
  closure(from: number, to: number): ExtensionJoin;
  crosses(from: number, move: TrackMove, joins: number | null): TrackBlock | null;
  onSeam(from: number, moves: ReadonlyArray<TrackMove>): boolean;
  pieceFit(from: number, move: TrackMove): PieceFit;
  pieceLabel(piece: TrackPieceDef): string;
  descent(from: number): DescentRun | null;
  branchEnd(end: number): boolean;
}

export interface ExtensionRun {
  readonly from: number;
  readonly start: Pose16;
  readonly choice: ExtensionChoice;
}

interface ChoiceCounts {
  readonly straights: number;
  readonly curves: number;
  readonly joinsEnd: boolean;
  readonly blocked: TrackBlock | null;
}

export interface TrackChoicePiece {
  readonly label: string;
  readonly end: number;
  readonly ends: number;
}

export interface DescentRun {
  readonly moves: ReadonlyArray<TrackMove>;
  readonly joins: number | null;
  readonly blocked: TrackBlock | null;
  readonly rises: Int8Array;
}

export type TrackChoiceView =
  | (ChoiceCounts & { readonly kind: ExtensionTurn | "join" | "descent" })
  | (ChoiceCounts & { readonly kind: "piece"; readonly piece: TrackChoicePiece });

export interface InLineGap {
  readonly studs: number;
  readonly straights: number;
  readonly leftoverStuds: number;
  readonly straightStuds: number;
}

export interface UnjoinedEndView {
  readonly studs: number;
  readonly refusal: TrackRefusal;
  readonly blocked: TrackBlock | null;
  readonly inLine: InLineGap | null;
}

const ALONG = 0;
function inLineGap(from: Pose16, to: Pose16, straightStuds: bigint): InLineGap | null {
  if (normalizeHeading16(to.heading - from.heading) !== HALF_TURN_16) return null;
  const local = rotateZeta16(subtractZeta16(to.position, from.position), -from.heading);
  const ahead = local[ALONG] ?? 0n;
  if (ahead <= 0n || local.some((coefficient, power) => power !== ALONG && coefficient !== 0n)) {
    return null;
  }
  const leftover = ahead % straightStuds;
  if (leftover === 0n) return null;
  return {
    studs: Number(ahead),
    straights: Number(ahead / straightStuds),
    leftoverStuds: Number(leftover),
    straightStuds: Number(straightStuds),
  };
}

export interface TrackExtendView {
  readonly at: PlaneStuds;
  readonly choices: ReadonlyArray<TrackChoiceView>;
  readonly index: number;
  readonly continuing: boolean;
  readonly unjoined: UnjoinedEndView | null;
  readonly fansOut: boolean;
}

interface EndOptions {
  readonly choices: ReadonlyArray<ExtensionChoice>;
  readonly unjoined: UnjoinedEndView | null;
}

interface Focus {
  readonly from: number;
  readonly options: EndOptions;
  index: number;
}

const SUGGESTED_JOIN_PIECES = 4;
const REARM_PIECES = 2;
const TURN_ORDER: ReadonlyArray<ExtensionTurn> = ["straight", "left", "right"];
const NO_ENDS: ReadonlyArray<number> = [];
const LIBRARY_ENTRY = 0;

function turnSeenFromAbove(move: TrackMove): ExtensionTurn {
  const turn = normalizeHeading16(move.turn);
  if (turn === 0) return "straight";
  return turn < HALF_TURN_16 ? "right" : "left";
}

function isTurnChoice(choice: ExtensionChoice): boolean {
  return choice.kind === "straight" || choice.kind === "left" || choice.kind === "right";
}

function choiceCounts(choice: ExtensionChoice): ChoiceCounts {
  const straights = choice.moves.filter((move) => move.turn === 0).length;
  return {
    straights,
    curves: choice.moves.length - straights,
    joinsEnd: choice.joins !== null,
    blocked: choice.blocked,
  };
}

function sameChoice(a: ExtensionChoice, b: ExtensionChoice): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "join" && b.kind === "join") return a.joins === b.joins;
  if (a.kind === "piece" && b.kind === "piece") {
    return a.moves[0].piece.id === b.moves[0].piece.id && a.moves[0].from === b.moves[0].from;
  }
  return true;
}

export class TrackExtension {
  private retained: { readonly from: number; readonly choice: ExtensionChoice } | null = null;
  private anchor: Pose16 | null = null;
  private anchorEnd: number | null = null;
  private continuing = false;
  private laidUnsettled = false;
  private focus: Focus | null = null;
  private preferred: PreferredKind = "straight";
  private piece: TrackMove | null = null;
  private readonly options = new Map<number, EndOptions>();
  private changes = 0;
  private chosenAt = -1;
  private chosenRun: ExtensionRun | null = null;
  private highlightedAt = -1;
  private highlightedEnds: ReadonlyArray<number> = NO_ENDS;
  private viewAt = -1;
  private extendView: TrackExtendView | null = null;

  constructor(private readonly site: ExtensionSite) {}

  get version(): number {
    return this.changes;
  }

  tablesChanged(): void {
    const focus = this.focus;
    const choice = focus?.options.choices[focus.index];
    if (focus && choice) this.retained = { from: focus.from, choice };
    this.options.clear();
    if (focus) this.focusWith(focus.from);
    this.changes++;
  }

  endsChanged(keepChoice = false): void {
    const focus = this.focus;
    const choice = focus?.options.choices[focus.index];
    if (!keepChoice) this.retained = null;
    else if (focus && choice) this.retained = { from: focus.from, choice };
    this.options.clear();
    this.focus = null;
    const lost = this.anchor;
    const previousEnd = this.anchorEnd;
    const previousContinuing = this.continuing;
    try {
      this.anchorEnd = lost === null ? null : this.endIndex(lost);
      if (this.anchorEnd === null) {
        this.anchor = null;
        this.continuing = false;
        if (lost !== null && !(this.laidUnsettled && this.site.endStands(lost))) {
          this.armNearest(lost, this.rearmReachLdu());
        }
      }
    } catch (error) {
      this.anchor = lost;
      this.anchorEnd = previousEnd;
      this.continuing = previousContinuing;
      throw error;
    }
    if (!this.site.graphSettling || this.anchor !== lost) this.laidUnsettled = false;
    this.changes++;
  }

  stopContinuing(): void {
    this.continuing = false;
  }

  armNear(xLdu: number, zLdu: number): boolean {
    if (this.anchorEnd !== null) return false;
    const end = this.nearestEnd(xLdu, zLdu, Number.POSITIVE_INFINITY);
    if (end === null) return false;
    this.armAt(this.site.endPoses()[end] ?? null);
    return true;
  }

  nextEnd(): boolean {
    const ends = this.site.endPoses();
    const order = ends
      .map((pose, index) => ({ index, at: zeta16ToStuds(pose.position) }))
      .filter(({ index }) => this.site.endMayJoin(index))
      .toSorted((a, b) => a.at.x - b.at.x || a.at.z - b.at.z || a.index - b.index);
    if (order.length === 0) return false;
    const from = order.findIndex(({ index }) => index === this.anchorEnd);
    const next = order[(from + 1) % order.length];
    if (!next || next.index === this.anchorEnd) return false;
    this.armAt(ends[next.index] ?? null);
    return true;
  }

  private armNearest(lost: Pose16, reachLdu: number): void {
    const at = zeta16ToStuds(lost.position);
    const end = this.nearestEnd(at.x * STUD_LDU, at.z * STUD_LDU, reachLdu);
    const pose = end === null ? undefined : this.site.endPoses()[end];
    if (pose === undefined) return;
    this.anchor = pose;
    this.anchorEnd = end;
    this.continuing = false;
  }

  private armAt(end: Pose16 | null): void {
    this.anchorAt(end);
    this.continuing = false;
  }

  private rearmReachLdu(): number {
    return REARM_PIECES * Number(this.site.kit.straightStuds) * STUD_LDU;
  }

  private nearestEnd(xLdu: number, zLdu: number, reachLdu: number): number | null {
    let best: number | null = null;
    let bestDistance = reachLdu;
    this.site.endPoses().forEach((pose, index) => {
      const at = zeta16ToStuds(pose.position);
      const distance = planeHypot(at.x * STUD_LDU - xLdu, at.z * STUD_LDU - zLdu);
      if (distance > bestDistance || !this.site.endMayJoin(index)) return;
      bestDistance = distance;
      best = index;
    });
    return best;
  }

  continueFrom(end: Pose16 | null): void {
    this.anchorAt(end);
    this.laidUnsettled = this.site.graphSettling;
    this.continuing = this.anchor !== null;
  }

  private anchorAt(end: Pose16 | null): void {
    this.anchorEnd = end === null ? null : this.endIndex(end);
    this.anchor = this.anchorEnd === null ? null : end;
    this.laidUnsettled = false;
    this.focus = null;
    this.retained = null;
    this.changes++;
  }

  laid(run: ExtensionRun, end: Pose16): void {
    if (run.choice.kind !== "join" && run.choice.kind !== "descent") {
      this.preferred = run.choice.kind;
    }
    this.continueFrom(end);
  }

  drop(): boolean {
    const anchored = this.anchor !== null;
    this.retained = null;
    this.anchor = null;
    this.anchorEnd = null;
    this.continuing = false;
    if (this.focus) this.changes++;
    this.focus = null;
    return anchored;
  }

  focusOn(hovered: number | null): void {
    const from = hovered ?? this.anchorEnd;
    if (from === (this.focus?.from ?? null)) return;
    this.changes++;
    if (from === null) {
      this.focus = null;
      this.retained = null;
      return;
    }
    this.focusWith(from);
  }

  append(piece: TrackPieceDef): boolean {
    const from = this.continuing ? this.anchorEnd : null;
    const move =
      this.piece?.piece.id === piece.id ? this.piece : continuingMove(piece, LIBRARY_ENTRY);
    if (from === null || move === null) return false;
    this.remember(move, from);
    return true;
  }

  nextEntry(): boolean {
    const focus = this.focus;
    const choice = focus?.options.choices[focus.index];
    if (!focus || choice?.kind !== "piece") return false;
    const [current] = choice.moves;
    const ends = current.piece.connectors.length;
    for (let step = 1; step < ends; step++) {
      const move = continuingMove(current.piece, (current.from + step) % ends);
      if (move === null) continue;
      this.remember(move, focus.from);
      return true;
    }
    return false;
  }

  cycle(step: 1 | -1): boolean {
    const focus = this.focus;
    if (!focus) return false;
    const count = focus.options.choices.length;
    return this.select((((focus.index + step) % count) + count) % count);
  }

  choose(turn: ExtensionTurn): boolean {
    const index = this.focus?.options.choices.findIndex((choice) => choice.kind === turn) ?? -1;
    return this.select(index);
  }

  chooseDescent(): boolean {
    if (!this.focus && this.anchorEnd !== null) {
      this.focusWith(this.anchorEnd);
      this.changes++;
    }
    const index =
      this.focus?.options.choices.findIndex((choice) => choice.kind === "descent") ?? -1;
    return this.select(index);
  }

  select(index: number): boolean {
    const focus = this.focus;
    if (!focus || index < 0 || index >= focus.options.choices.length) return false;
    if (focus.index !== index) this.changes++;
    focus.index = index;
    this.retained = null;
    return true;
  }

  chosen(): ExtensionRun | null {
    if (this.chosenAt !== this.changes) {
      this.chosenRun = this.findChosen();
      this.chosenAt = this.changes;
    }
    return this.chosenRun;
  }

  highlighted(): ReadonlyArray<number> {
    if (this.highlightedAt !== this.changes) {
      this.highlightedEnds = this.findHighlighted();
      this.highlightedAt = this.changes;
    }
    return this.highlightedEnds;
  }

  view(): TrackExtendView | null {
    if (this.viewAt !== this.changes) {
      this.extendView = this.buildView();
      this.viewAt = this.changes;
    }
    return this.extendView;
  }

  private remember(move: TrackMove, from: number): void {
    this.retained = null;
    this.piece = move;
    this.preferred = "piece";
    this.options.clear();
    this.focusWith(from);
    this.changes++;
  }

  private focusWith(from: number): void {
    const options = this.optionsFrom(from);
    const retained = this.retained;
    const kept =
      retained !== null && retained.from === from
        ? options.choices.findIndex((choice) => sameChoice(choice, retained.choice))
        : -1;
    const index = kept >= 0 ? kept : this.suggested(options.choices, from);
    this.focus = { from, options, index };
    this.retained = null;
  }

  private findChosen(): ExtensionRun | null {
    const focus = this.focus;
    const choice = focus?.options.choices[focus.index];
    const start = focus ? this.site.endPoses()[focus.from] : undefined;
    if (!focus || !choice || !start) return null;
    return { from: focus.from, start, choice };
  }

  private findHighlighted(): ReadonlyArray<number> {
    const run = this.chosen();
    if (!run) return NO_ENDS;
    return run.choice.joins === null ? [run.from] : [run.from, run.choice.joins];
  }

  private buildView(): TrackExtendView | null {
    const focus = this.focus;
    const end = focus ? this.site.endPoses()[focus.from] : undefined;
    if (!focus || !end) return null;
    const turns = focus.options.choices.filter(isTurnChoice);
    return {
      at: zeta16ToStuds(end.position),
      choices: focus.options.choices.map((choice) => this.choiceView(choice)),
      index: focus.index,
      continuing: this.anchorEnd !== null && this.anchorEnd === focus.from,
      unjoined: focus.options.unjoined,
      fansOut:
        turns.length > 0 &&
        turns.every((choice) => choice.blocked?.code === TRACK_REASON.crossesPiece) &&
        this.site.branchEnd(focus.from),
    };
  }

  private choiceView(choice: ExtensionChoice): TrackChoiceView {
    const counts = choiceCounts(choice);
    if (choice.kind !== "piece") return { kind: choice.kind, ...counts };
    const [move] = choice.moves;
    const piece: TrackChoicePiece = {
      label: this.site.pieceLabel(move.piece),
      end: move.from,
      ends: move.piece.connectors.length,
    };
    return { kind: "piece", ...counts, piece };
  }

  private endIndex(pose: Pose16): number | null {
    const index = this.site.endPoses().findIndex((end) => pose16Equals(end, pose));
    return index < 0 || !this.site.endMayJoin(index) ? null : index;
  }

  private suggested(choices: ReadonlyArray<ExtensionChoice>, from: number): number {
    const preferred = this.preferredChoice(choices);
    const chosen = choices[preferred];
    if (!chosen || !this.site.onSeam(from, chosen.moves)) return preferred;
    const clear = choices.findIndex(
      (choice) => choice.blocked === null && !this.site.onSeam(from, choice.moves),
    );
    return clear >= 0 ? clear : preferred;
  }

  private preferredChoice(choices: ReadonlyArray<ExtensionChoice>): number {
    const piece = choices.findIndex((choice) => choice.kind === "piece");
    if (this.preferred === "piece" && piece >= 0) return piece;
    let shortest = -1;
    choices.forEach((choice, index) => {
      if (choice.blocked !== null || choice.joins === null) return;
      if (choice.moves.length > SUGGESTED_JOIN_PIECES) return;
      const best = choices[shortest];
      if (!best || choice.moves.length < best.moves.length) shortest = index;
    });
    if (shortest >= 0) return shortest;
    return Math.max(
      0,
      choices.findIndex((choice) => choice.kind === this.preferred),
    );
  }

  private optionsFrom(from: number): EndOptions {
    const cached = this.options.get(from);
    if (cached) return cached;
    const { kit } = this.site;
    const turns = [kit.straight, kit.left, kit.right]
      .map((move): TurnChoice => {
        const joins = this.site.joinedEnd(from, move);
        return {
          kind: turnSeenFromAbove(move),
          moves: [move],
          joins,
          blocked: this.site.crosses(from, move, joins),
        };
      })
      .toSorted((a, b) => TURN_ORDER.indexOf(a.kind) - TURN_ORDER.indexOf(b.kind));
    const remembered = this.piece;
    const library: ReadonlyArray<SingleChoice> =
      remembered === null
        ? []
        : [{ kind: "piece", moves: [remembered], ...this.site.pieceFit(from, remembered) }];
    const nearest = this.site.joinTargets(this.site.endPoses(), from)[0] ?? [];
    const joins: ExtensionChoice[] = [];
    let unjoined: UnjoinedEndView | null = null;
    nearest.forEach(({ index, distanceLdu }, rank) => {
      const result = this.site.closure(from, index);
      if (result.kind === "refused") {
        if (rank === 0) {
          const ends = this.site.endPoses();
          const start = ends[from];
          const target = ends[index];
          unjoined = {
            studs: distanceLdu / STUD_LDU,
            refusal: result.refusal,
            blocked: result.blocked,
            inLine: start && target ? inLineGap(start, target, kit.straightStuds) : null,
          };
        }
        return;
      }
      const moves = runMoves(kit, result.run);
      if (moves.length > 1) joins.push({ kind: "join", moves, joins: index, blocked: null });
    });
    const descent = this.site.descent(from);
    const descents: ReadonlyArray<ExtensionChoice> = descent
      ? [{ kind: "descent", ...descent }]
      : [];
    const options: EndOptions = {
      choices: [
        ...turns,
        ...descents,
        ...library,
        ...joins.toSorted((a, b) => a.moves.length - b.moves.length),
      ],
      unjoined,
    };
    this.options.set(from, options);
    return options;
  }
}
