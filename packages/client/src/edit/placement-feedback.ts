import { STUD_LDU } from "@brr/math";
import type { GhostVerdict, WorldBox } from "@brr/render";
import type { FillView } from "./fill-tool.ts";
import { onHiddenLayer, reasonText } from "../outcomes/reason-text.ts";
import {
  effectivePlacementMode,
  magnetMove,
  type MagnetMove,
  type PlacementModeView,
} from "./placement-mode.ts";
import {
  distinctJoints,
  fittedBridges,
  type ConnectorKindView,
  type ConnectorSectionView,
  type HoverBridgeCount,
  type HoverMateCount,
  type HoverRefusalHit,
  type LeftJoinView,
  type PlacedModelView,
  type PlacementHover,
  type SeamShortfall,
  type PlacementMode,
  type SectionProfile,
} from "./placement-hover.ts";
import { NO_HELD_PLAN_HINTS, heldPlanText, type HeldPlanHint } from "./held-plan-hint.ts";
import { mixedRailText } from "./mixed-rails.ts";
import type { RailMismatch } from "./track-drag.ts";
import { studsText } from "./size-labels.ts";
import type { ScreenSide, StreetFacing } from "./street-facing.ts";
import type { TrackRoom } from "./track-drawing.ts";
import { trackRoomText, trackRoomWarns } from "./track-room-text.ts";
import type { CoupledEnd } from "../trains/rail-yard.ts";

export type PlacementTone = "fits" | "mates" | "warns" | "refused" | "pending" | "waiting";

export type ConnectorBadge = "inferred";

export interface BadgeCount {
  readonly badge: ConnectorBadge;
  readonly connectors: number;
}

type PlacementLineKind =
  | "pending"
  | "waiting"
  | "loading"
  | "queued"
  | "refusal"
  | "joints"
  | "snap"
  | "mates"
  | "pins"
  | "lift"
  | "loose"
  | "lifts"
  | "track"
  | "track-miss"
  | "seam"
  | "turn"
  | "street"
  | "rails"
  | "plan"
  | "leaves"
  | "stage"
  | "road"
  | "road-issue";

export interface PlacementLine {
  readonly kind: PlacementLineKind;
  readonly text: string;
  readonly badges: ReadonlyArray<BadgeCount>;
}

export interface PlacementFeedback {
  readonly tone: PlacementTone;
  readonly mode: PlacementMode;
  readonly lines: ReadonlyArray<PlacementLine>;
}

export interface RailCoupling {
  readonly end: CoupledEnd;
  readonly train: string;
}

interface PlacementHoverInput {
  readonly refusal: string | null;
  readonly waiting?: string | null;
  readonly onRails?: boolean;
  readonly couples?: RailCoupling | null;
  readonly placement: PlacementHover | null;
  readonly streetFacing?: StreetFacing | null;
  readonly plan?: ReadonlyArray<HeldPlanHint>;
  readonly pastStage?: boolean;
  readonly trackRoom?: TrackRoom | null;
}

type PlacementGestureView =
  | { readonly kind: "box" }
  | {
      readonly kind: "move" | "paste";
      readonly refusal: string | null;
      readonly placement: PlacementHover | null;
      readonly heldByOwnTrack?: boolean;
      readonly leaves: ReadonlyArray<LeftJoinView>;
      readonly plan?: ReadonlyArray<HeldPlanHint>;
      readonly mixedRails?: RailMismatch | null;
    }
  | { readonly kind: "train"; readonly refusal: string | null };

type HeldGroupGesture = Extract<
  PlacementGestureView,
  { readonly kind: "move" | "paste" | "train" }
>;

export interface PickCue {
  readonly name: string;
  readonly failed: boolean;
}

export interface QueuedPlacementView {
  readonly x: number;
  readonly z: number;
}

export interface LabelledItem {
  readonly id: string;
  readonly label: string;
  readonly shortLabel?: string;
}

interface RoadPartnerInput {
  readonly item: string | null;
  readonly continues: number;
  readonly level: number;
  readonly mismatched: number;
  readonly ends: number;
  readonly stepped: number;
  readonly stepPlates: number | null;
}

interface RoadMeetingInput {
  readonly partners: ReadonlyArray<RoadPartnerInput>;
}

export interface PlacementView extends PlacementModeView {
  readonly mode: string;
  readonly hover: PlacementHoverInput | null;
  readonly heldVehicleIssue?: string | null;
  readonly heldVehicleRuns?: boolean;
  readonly ghostSettled: boolean;
  readonly gesture: PlacementGestureView | null;
  readonly fillDraft: FillView | null;
  readonly pendingItem: string | null;
  readonly pickCue?: PickCue | null;
  readonly queuedPlacement: QueuedPlacementView | null;
  readonly catalog: ReadonlyArray<LabelledItem>;
  readonly snap?: RoadMeetingInput | null;
}

export interface SettleView extends PlacementModeView {
  readonly mode: string;
  readonly hover: { readonly x: number; readonly z: number } | null;
  readonly placements: number;
  readonly ghostRot: number;
  readonly activeItem: string | null;
  readonly ghostSettled: boolean;
  readonly history: { readonly undoDepth: number };
}

const PLACE_MODE = "place";
const ON_THE_RAILS = "On the rails";
const SELECT_MODE = "select";

export function itemLabel(catalog: ReadonlyArray<LabelledItem>, id: string | null): string {
  const label = catalog.find((item) => item.id === id)?.label ?? id ?? "";
  return label.replaceAll("_", " ");
}

function heldHover(view: PlacementView): PlacementHoverInput | null {
  if (view.mode !== PLACE_MODE || view.ghostSettled || view.fillDraft !== null) return null;
  return view.hover;
}

function heldGroup(view: PlacementView): HeldGroupGesture | null {
  const { gesture } = view;
  if (view.mode !== SELECT_MODE || gesture === null || gesture.kind === "box") return null;
  return gesture;
}

function chosenMode(view: PlacementView): PlacementMode {
  return effectivePlacementMode(view.placementMode, view.placementModeOverride);
}

function groupPlacement(group: HeldGroupGesture): PlacementHover | null {
  return group.kind === "train" ? null : group.placement;
}

function groupPlan(group: HeldGroupGesture): ReadonlyArray<HeldPlanHint> {
  return group.kind === "train" ? NO_HELD_PLAN_HINTS : (group.plan ?? NO_HELD_PLAN_HINTS);
}

function warnedTone<T extends PlacementTone>(placed: T, warned: boolean): T | "warns" {
  const placeable = placed === "fits" || placed === "mates";
  return placeable && warned ? "warns" : placed;
}

function groupFeedback(view: PlacementView, group: HeldGroupGesture): PlacementFeedback {
  const mode = chosenMode(view);
  const plan = groupPlan(group);
  const placement = groupPlacement(group);
  const mixed = group.kind === "train" ? null : (group.mixedRails ?? null);
  if (placement) {
    const hover = { refusal: group.refusal, placement };
    const placed = placementTone(hover);
    if (placed === "pending") {
      const pinLines = bridgeLines(placement.bridges.filter((bridge) => bridge.waiting));
      return {
        tone: placed,
        mode: placement.mode,
        lines: [...pinLines, line("pending", FINDING_A_FIT)],
      };
    }
    const lines = placementLines(hover, placement);
    if (group.kind !== "train" && group.heldByOwnTrack) {
      const loose = lines.findIndex((shown) => shown.kind === "loose");
      if (loose >= 0) lines[loose] = line("lift", "Held by the track that came along");
    }
    if (mixed !== null) lines.push(line("rails", mixedRailText(mixed)));
    const left = group.kind === "train" ? null : leftJoins(group.leaves);
    if (left !== null && placement.accepted) {
      lines.push(line("leaves", `Unjoins from ${left.names} (${jointCount(left.joints)})`));
    }
    const tone = warnedTone(
      placed,
      plan.length > 0 || seamShort(placement) || mixed?.mixedSystems === true,
    );
    if (tone === "warns" && plan.length > 0) lines.push(line("plan", heldPlanText(plan)));
    return { tone, mode: placement.mode, lines };
  }
  if (group.refusal !== null)
    return { tone: "refused", mode, lines: [line("refusal", group.refusal)] };
  const tone = warnedTone("fits", plan.length > 0 || mixed?.mixedSystems === true);
  if (tone !== "warns" && mixed === null) return { tone, mode, lines: NO_LINES };
  const lines = mixed === null ? [] : [line("rails", mixedRailText(mixed))];
  if (plan.length > 0) lines.push(line("plan", heldPlanText(plan)));
  return { tone, mode, lines };
}

export interface LeftJoins {
  readonly names: string;
  readonly joints: number;
}

export function leftJoins(leaves: ReadonlyArray<LeftJoinView>): LeftJoins | null {
  const names = modelNames(leaves.map(({ placed }) => placed));
  if (names === null) return null;
  let joints = 0;
  for (const left of leaves) joints += left.joints;
  return { names, joints };
}

function jointCount(joints: number): string {
  return `${joints} ${joints === 1 ? "joint" : "joints"}`;
}

function shownMode(view: PlacementView): PlacementMode {
  return view.hover?.placement?.mode ?? chosenMode(view);
}

function sameHeldCell(before: SettleView, after: SettleView): boolean {
  return (
    before.hover !== null &&
    after.hover !== null &&
    before.hover.x === after.hover.x &&
    before.hover.z === after.hover.z &&
    before.ghostRot === after.ghostRot &&
    before.activeItem === after.activeItem
  );
}

function sameAsk(before: SettleView, after: SettleView): boolean {
  return (
    before.placementMode === after.placementMode &&
    before.placementModeOverride === after.placementModeOverride
  );
}

export function ghostSettles(before: SettleView, after: SettleView, dropping: boolean): boolean {
  if (after.mode !== PLACE_MODE || before.mode !== PLACE_MODE) return false;
  if (!sameHeldCell(before, after) || !sameAsk(before, after)) return false;
  const dropped = dropping && after.history.undoDepth > before.history.undoDepth;
  if (dropped || after.placements !== before.placements) return dropped;
  return before.ghostSettled;
}

interface ConnectorNoun {
  readonly one: string;
  readonly many: string;
}

function noun(one: string): ConnectorNoun {
  return { one, many: `${one}s` };
}

const STUD = noun("stud");
const STUD_HOLDER = noun("stud holder");
const PIN = noun("pin");
const PIN_HOLE = noun("pin hole");
const AXLE = noun("axle");
const AXLE_HOLE = noun("axle hole");
const HINGE_FINGER = noun("hinge finger");
const BALL = noun("ball");
const BALL_SOCKET = noun("ball socket");
const SQUARE_PEG = noun("square peg");
const SQUARE_SOCKET = noun("square socket");
const SEAT_PLUG = noun("seat plug");
const SEAT = noun("seat");
const ROUND_PEG = noun("round peg");
const ROUND_SOCKET = noun("round socket");
const DEGREES_PER_QUARTER_TURN = 90;
const NO_BADGES: ReadonlyArray<BadgeCount> = [];
const NO_LINES: ReadonlyArray<PlacementLine> = [];
const UNPLACEABLE = "Can't place here";
const FINDING_A_FIT = "Finding a fit…";
const PAST_STAGE = "Past the table's edge: the table grows to take it";

function hasProfile(kind: ConnectorKindView, profile: SectionProfile): boolean {
  return kind.sections.some((section) => section.profile === profile);
}

function counterbored(sections: ReadonlyArray<ConnectorSectionView>): boolean {
  const first = sections[0];
  const last = sections.at(-1);
  if (!first || !last || sections.length < 3) return false;
  const narrowest = Math.min(...sections.slice(1, -1).map((section) => section.sizeLdu));
  return narrowest < first.sizeLdu && narrowest < last.sizeLdu;
}

function connectorNoun(kind: ConnectorKindView): ConnectorNoun {
  if (kind.stud) return STUD;
  const male = kind.gender === "male";
  if (hasProfile(kind, "axle")) return male ? AXLE : AXLE_HOLE;
  if (hasProfile(kind, "finger")) return HINGE_FINGER;
  if (hasProfile(kind, "sphere")) return male ? BALL : BALL_SOCKET;
  if (male && hasProfile(kind, "flare")) return PIN;
  const allRound = kind.sections.every((section) => section.profile === "round");
  if (!male && kind.slides && allRound && counterbored(kind.sections)) return PIN_HOLE;
  if (hasProfile(kind, "square")) return male ? SQUARE_PEG : SQUARE_SOCKET;
  if (hasProfile(kind, "box")) return male ? SEAT_PLUG : SEAT;
  return male ? ROUND_PEG : ROUND_SOCKET;
}

function sharedNoun(kinds: ReadonlyArray<ConnectorKindView>): ConnectorNoun | null {
  const nouns = new Set(kinds.map(connectorNoun));
  const [only] = nouns;
  return nouns.size === 1 && only ? only : null;
}

function counted(count: number, what: ConnectorNoun): string {
  return `${count} ${count === 1 ? what.one : what.many}`;
}

function verb(count: number, one: string, many: string): string {
  return count === 1 ? one : many;
}

function shownName(model: PlacedModelView): string {
  return model.label || model.item;
}

function modelName(model: PlacedModelView): string {
  return `${shownName(model)}${onHiddenLayer(model.hiddenLayer)}`;
}

function isHidden(model: PlacedModelView): boolean {
  return model.hiddenLayer !== undefined;
}

function isShown(model: PlacedModelView): boolean {
  return model.hiddenLayer === undefined;
}

function distinctModels(
  models: ReadonlyArray<PlacedModelView>,
  byName: boolean,
): PlacedModelView[] {
  const seen = new Set<string>();
  const distinct: PlacedModelView[] = [];
  for (const model of models) {
    const key = byName
      ? modelName(model)
      : `${model.item}@${model.pose.x},${model.pose.yPlates},${model.pose.z}`;
    if (seen.has(key)) continue;
    seen.add(key);
    distinct.push(model);
  }
  return distinct;
}

function listedNames(labels: ReadonlyArray<string>): string | null {
  const [first, second] = labels;
  if (first === undefined) return null;
  if (second === undefined) return first;
  return labels.length === 2 ? `${first} and ${second}` : `${first} and ${labels.length - 1} more`;
}

function modelNames(models: ReadonlyArray<PlacedModelView>, byName = false): string | null {
  const distinct = distinctModels(models, byName);
  const layer = distinct[0]?.hiddenLayer;
  if (distinct.every((model) => model.hiddenLayer?.id === layer?.id)) {
    const listed = listedNames(distinct.map(shownName));
    return listed === null ? null : `${listed}${onHiddenLayer(layer)}`;
  }
  return listedNames([...distinct.filter(isHidden), ...distinct.filter(isShown)].map(modelName));
}

function plates(count: number): string {
  return `${count} ${count === 1 ? "plate" : "plates"}`;
}

function seamText(count: number, models: string | null, holesHeld: boolean): string {
  const lineUp = verb(count, "lines up flush", "line up flush");
  const goIn = `${counted(count, PIN)} ${verb(count, "goes in", "go in")}`;
  if (holesHeld)
    return `${counted(count, PIN_HOLE)} ${lineUp}${models ? ` with ${models}` : ""}, ${goIn}`;
  return `${counted(count, PIN_HOLE)}${models ? ` on ${models}` : ""} ${lineUp}, ${goIn}`;
}

interface MateWording {
  readonly held: ConnectorNoun;
  readonly partner: ConnectorNoun | null;
  readonly models: string | null;
  readonly female: boolean;
}

function heldNoun(kind: ConnectorKindView, partner: ConnectorNoun | null): ConnectorNoun {
  return kind.gender === "female" && partner === STUD ? STUD_HOLDER : connectorNoun(kind);
}

function mateWording(mate: HoverMateCount, byName: boolean): MateWording {
  const partner = sharedNoun(mate.partnerKinds);
  return {
    held: heldNoun(mate.kind, partner),
    partner,
    models: modelNames(mate.partners, byName),
    female: mate.kind.gender === "female",
  };
}

function wordingKey({ held, partner, models, female }: MateWording): string {
  return JSON.stringify([held.one, partner?.one ?? null, models, female]);
}

function mateText(count: number, { held, partner, models, female }: MateWording): string {
  const holes = female ? held : partner;
  const pegs = female ? partner : held;
  if (holes === PIN_HOLE && pegs === PIN) return seamText(count, models, female);
  if (held === STUD_HOLDER) {
    return `${counted(count, STUD)}${models ? ` of ${models}` : ""} ${verb(count, "holds", "hold")} it`;
  }
  if (held === STUD) {
    return models
      ? `${counted(count, STUD)} ${verb(count, "goes into", "go into")} ${models}`
      : `${counted(count, STUD)} ${verb(count, "goes in", "go in")}`;
  }
  if (held === HINGE_FINGER) {
    return `${counted(count, held)} ${verb(count, "interlocks", "interlock")}${models ? ` with ${models}` : ""}`;
  }
  if (female) {
    const taken = partner ? counted(count, partner) : "connectors";
    return `${counted(count, held)} ${verb(count, "takes", "take")} ${taken}${models ? ` from ${models}` : ""}`;
  }
  const target = partner ? `${counted(count, partner)}${models ? ` on ${models}` : ""}` : models;
  return target
    ? `${counted(count, held)} ${verb(count, "goes into", "go into")} ${target}`
    : `${counted(count, held)} ${verb(count, "goes in", "go in")}`;
}

function studSteps(move: MagnetMove): string | null {
  const most = Math.max(move.studsX, move.studsZ);
  const least = Math.min(move.studsX, move.studsZ);
  if (most === 0) return null;
  if (least === 0) return `${most} ${most === 1 ? "stud" : "studs"}`;
  return `${most} by ${least} studs`;
}

function moved(move: MagnetMove | null): move is MagnetMove {
  return move !== null && (move.studsX !== 0 || move.studsZ !== 0 || move.plates !== 0);
}

function trackJoinsText(joins: number, ends: number): string {
  return `track joins at ${joins} of ${ends} ${ends === 1 ? "end" : "ends"}`;
}

function trackPartners(seam: ReadonlyArray<SeamShortfall>): string {
  const byName = new Map<string, number>();
  for (const { partner, endsJoined } of seam) {
    if (endsJoined === 0) continue;
    const name = partner ? modelName(partner) : "the laid track";
    byName.set(name, (byName.get(name) ?? 0) + endsJoined);
  }
  if (byName.size === 0) return "";
  if (byName.size === 1) return ` · ${[...byName.keys()].join("")}`;
  return ` · ${[...byName].map(([name, ends]) => `${name} (${ends})`).join(", ")}`;
}

function trackLines({
  trackEnds,
  trackJoins,
  trackMiss,
  mixedRails,
  seam,
}: PlacementHover): PlacementLine[] {
  const joins =
    trackEnds === 0
      ? []
      : [line("track", trackJoinsText(trackJoins, trackEnds) + trackPartners(seam ?? NO_SEAM))];
  const rails = mixedRails === undefined ? [] : [line("rails", mixedRailText(mixedRails))];
  const misses = (seam ?? NO_SEAM).filter(
    (row) => row.endsMissed > 0 && (trackMiss === undefined || row.missSource !== "near"),
  );
  const near =
    trackMiss === undefined
      ? []
      : [line("track-miss", trackMiss.map((miss) => reasonText(miss)).join("; "))];
  return [
    ...joins,
    ...rails,
    ...near,
    ...misses.map((row) => line("track-miss", seamMissText(row))),
  ];
}

const NO_SEAM: ReadonlyArray<SeamShortfall> = [];

function studsApart(ldu: number): string {
  const studs = studsText(Math.abs(ldu));
  return `${studs} ${studs === "1" ? "stud" : "studs"}`;
}

function trackOf(partner: PlacedModelView): string {
  return isHidden(partner) ? `the track of ${modelName(partner)}` : `${shownName(partner)}'s track`;
}

function seamMissText(row: SeamShortfall): string {
  const apart: string[] = [];
  if (row.missAlongLdu !== 0) apart.push(`${studsApart(row.missAlongLdu)} along`);
  if (row.missAsideLdu !== 0) apart.push(`${studsApart(row.missAsideLdu)} aside`);
  if (row.missPlates !== 0) {
    apart.push(`${plates(Math.abs(row.missPlates))} ${row.missPlates > 0 ? "lower" : "higher"}`);
  }
  const whose = row.partner ? trackOf(row.partner) : "the laid track";
  return `its track misses ${whose} by ${apart.join(" and ")}`;
}

function seamLines({ seam }: PlacementHover): PlacementLine[] {
  const lines: PlacementLine[] = [];
  for (const { partner, pinsMet, pinPlaces } of seam ?? NO_SEAM) {
    if (pinsMet >= pinPlaces) continue;
    const along = partner ? ` along ${modelName(partner)}` : "";
    const places = pinPlaces === 1 ? "place" : "places";
    lines.push(line("seam", `Pins meet at ${pinsMet} of ${pinPlaces} ${places}${along}`));
  }
  return lines;
}

function trackJoined(placement: PlacementHover): boolean {
  return placement.trackJoins > 0 || (placement.seam ?? NO_SEAM).some((row) => row.endsJoined > 0);
}

function seamShort(placement: PlacementHover | null): boolean {
  if (placement?.accepted !== true) return false;
  return (
    placement.trackMiss !== undefined ||
    (placement.seam ?? NO_SEAM).some(
      ({ pinsMet, pinPlaces, endsMissed }) => pinsMet < pinPlaces || endsMissed > 0,
    )
  );
}

function jointsText(joints: number): string {
  return `Mates at ${joints} ${joints === 1 ? "joint" : "joints"}`;
}

function snapText(move: MagnetMove, mates: ReadonlyArray<HoverMateCount>): string {
  const met = sharedNoun(mates.flatMap((mate) => mate.partnerKinds));
  const steps: string[] = [];
  const studs = studSteps(move);
  if (studs !== null) steps.push(studs);
  if (move.plates !== 0) {
    steps.push(`${plates(Math.abs(move.plates))} ${move.plates > 0 ? "up" : "down"}`);
  }
  const snapped = `Snapped ${steps.join(" and ")}`;
  return met ? `${snapped} to meet the ${met.many}` : `${snapped} to mate`;
}

function looseText(placement: PlacementHover): string | null {
  const on = modelNames(placement.restsOn);
  if (placement.pose.yPlates > 0) {
    return `Stands loose ${plates(placement.pose.yPlates)} up${on ? ` on ${on}` : ""}, not clipped`;
  }
  return on ? `Stands loose on ${on}, not clipped` : null;
}

function turnText(turnMates: ReadonlyArray<HoverMateCount>, turnRot: number): string {
  const met = sharedNoun(turnMates.flatMap((mate) => mate.partnerKinds));
  const to = `Turn it to ${turnRot * DEGREES_PER_QUARTER_TURN}°`;
  return met ? `${to} to meet the ${met.many}` : `${to} to snap here`;
}

const SCREEN_WORDS: Readonly<Record<ScreenSide, string>> = {
  near: "you",
  far: "away from you",
  left: "left",
  right: "right",
};
const PLAN_WORDS: Readonly<Record<ScreenSide, string>> = {
  near: "down",
  far: "up",
  left: "left",
  right: "right",
};

export function streetText({ sides, plan }: StreetFacing): string {
  const words = plan ? PLAN_WORDS : SCREEN_WORDS;
  const named = sides.map((side) => words[side]);
  const listed =
    named.length < 2 ? (named[0] ?? "") : `${named.slice(0, -1).join(", ")} and ${named.at(-1)}`;
  return sides.length < 2 ? `Street side faces ${listed}` : `Street sides face ${listed}`;
}

function badgesOf(mates: ReadonlyArray<HoverMateCount>): ReadonlyArray<BadgeCount> {
  let inferred = 0;
  for (const mate of mates) inferred += mate.inferred;
  return inferred > 0 ? [{ badge: "inferred", connectors: inferred }] : NO_BADGES;
}

function joined(mates: ReadonlyArray<HoverMateCount>): ReadonlyArray<HoverMateCount> {
  return mates.filter((mate) => mate.joints > 0);
}

function countedPegs(
  held: ConnectorNoun,
  partner: ConnectorNoun | null,
  female: boolean,
): ConnectorNoun | null {
  const pegs = female ? partner : held;
  const holes = female ? held : partner;
  if (pegs === STUD || held === STUD_HOLDER || pegs === null) return null;
  if (holes === PIN_HOLE && pegs === PIN) return null;
  return pegs;
}

export function countsSeats(
  kind: ConnectorKindView,
  partnerKinds: ReadonlyArray<ConnectorKindView>,
): boolean {
  const partner = sharedNoun(partnerKinds);
  return countedPegs(heldNoun(kind, partner), partner, kind.gender === "female") !== null;
}

function heldByText(group: ReadonlyArray<HoverMateCount>, wording: MateWording): string | null {
  const pegs = countedPegs(wording.held, wording.partner, wording.female);
  if (pegs === null) return null;
  let engaged = 0;
  let seatable = 0;
  for (const mate of group) {
    engaged += mate.connectors;
    seatable += mate.seatable;
  }
  return engaged < seatable ? `held by ${engaged} of ${seatable} ${pegs.many}` : null;
}

function mateLines(mates: ReadonlyArray<HoverMateCount>, byName = false): PlacementLine[] {
  const alike = new Map<
    string,
    { readonly wording: MateWording; readonly mates: HoverMateCount[] }
  >();
  for (const mate of mates) {
    const wording = mateWording(mate, byName);
    const key = wordingKey(wording);
    const group = alike.get(key);
    if (group) group.mates.push(mate);
    else alike.set(key, { wording, mates: [mate] });
  }
  return [...alike.values()].map(({ wording, mates: group }) => {
    const text = mateText(distinctJoints(group), wording);
    const heldBy = heldByText(group, wording);
    return {
      kind: "mates",
      text: heldBy === null ? text : `${text} · ${heldBy}`,
      badges: badgesOf(group),
    };
  });
}

function bridgeText({ pin, holes, waiting }: HoverBridgeCount, models: string): string {
  if (waiting) return `Finding pins to join ${models}`;
  return pin === null
    ? `Pin holes line up with ${models}, but no pin fits`
    : `Adds ${holes} × ${pin} to join ${models}`;
}

function bridgeLines(bridges: ReadonlyArray<HoverBridgeCount>): PlacementLine[] {
  return bridges.flatMap((bridge) => {
    const models = modelNames(bridge.partners);
    return models === null ? [] : [line("pins", bridgeText(bridge, models))];
  });
}

function line(kind: PlacementLineKind, text: string): PlacementLine {
  return { kind, text, badges: NO_BADGES };
}

function searching(placement: PlacementHover | null): boolean {
  return placement !== null && !placement.settled;
}

function placementTone(hover: PlacementHoverInput): PlacementTone {
  const { placement } = hover;
  if (hover.waiting) return "waiting";
  if (searching(placement)) return "pending";
  if (!placement) return hover.refusal === null ? "fits" : "refused";
  if (!placement.accepted) return "refused";
  return joined(placement.mates).length > 0 ||
    fittedBridges(placement.bridges) > 0 ||
    trackJoined(placement)
    ? "mates"
    : "fits";
}

function turnToSnap(placement: PlacementHover): boolean {
  return placement.turnSettled && placement.turnBlocksSnap;
}

function placementLines(hover: PlacementHoverInput, placement: PlacementHover): PlacementLine[] {
  const lines: PlacementLine[] = [];
  if (!placement.accepted) {
    lines.push(line("refusal", hover.refusal ?? UNPLACEABLE));
    lines.push(...trackLines(placement));
  } else {
    if (placement.lifts.length > 0) {
      const refills = placement.refills ?? 0;
      const around = refills > 0 ? ` and lays ${plates(refills)} around it` : "";
      lines.push(line("lifts", `Click replaces ${plates(placement.lifts.length)}${around}`));
    }
    if (placement.replacesTrack !== undefined && placement.replacesTrack > 0) {
      const count = placement.replacesTrack;
      lines.push(
        line(
          "lifts",
          `Click replaces ${count} track ${count === 1 ? "piece" : "pieces"} laid there`,
        ),
      );
    }
    const mates = joined(placement.mates);
    const kindLines = mateLines(mates);
    const pinLines = bridgeLines(placement.bridges);
    const pinned = fittedBridges(placement.bridges);
    const joints = placement.joints + pinned;
    if (joints > 0 && kindLines.length + pinLines.length > 1) {
      lines.push(line("joints", jointsText(joints)));
    }
    const move = magnetMove(placement);
    if (moved(move) && mates.length + pinned > 0) lines.push(line("snap", snapText(move, mates)));
    lines.push(...kindLines, ...pinLines, ...seamLines(placement));
    lines.push(...trackLines(placement));
    if (mates.length + pinned === 0 && placement.lifts.length === 0 && !trackJoined(placement)) {
      const loose = looseText(placement);
      if (loose !== null) lines.push(line("loose", loose));
    } else if (placement.lifted && placement.pose.yPlates > 0) {
      const on = modelNames(placement.restsOn);
      lines.push(
        line("lift", `Lands ${plates(placement.pose.yPlates)} up${on ? ` on ${on}` : ""}`),
      );
    }
  }
  if (turnToSnap(placement)) {
    const { turnMates, turnRot } = placement;
    lines.push({ kind: "turn", text: turnText(turnMates, turnRot), badges: badgesOf(turnMates) });
  }
  return lines;
}

const feedbackShown = new WeakMap<PlacementView, PlacementFeedback | null>();

export function placementFeedback(view: PlacementView): PlacementFeedback | null {
  const known = feedbackShown.get(view);
  if (known !== undefined) return known;
  const feedback = feedbackOf(view);
  feedbackShown.set(view, feedback);
  return feedback;
}

export interface PlacementVerdict {
  readonly word: string;
  readonly accepted: boolean;
}

export function placementVerdict(tone: PlacementTone): PlacementVerdict | null {
  switch (tone) {
    case "fits":
      return { word: "Fits", accepted: true };
    case "mates":
      return { word: "Joins", accepted: true };
    case "warns":
      return { word: "Fits, with a warning", accepted: true };
    case "refused":
      return { word: "Refused", accepted: false };
    case "pending":
    case "waiting":
      return null;
    default: {
      const unhandled: never = tone;
      throw new Error(`unhandled placement tone ${String(unhandled)}`);
    }
  }
}

export function queuedText({ x, z }: QueuedPlacementView): string {
  return `Queued at ${studsText(x)}, ${studsText(z)}`;
}

function heldTone(view: PlacementView, hover: PlacementHoverInput): PlacementTone {
  if (view.pendingItem !== null) return "waiting";
  return warnedTone(placementTone(hover), needsAttention(view, hover));
}

function needsAttention(view: PlacementView, hover: PlacementHoverInput): boolean {
  const planWarns = (hover.plan ?? NO_HELD_PLAN_HINTS).length > 0;
  return (
    planWarns ||
    hover.placement?.mixedRails?.mixedSystems === true ||
    seamShort(hover.placement) ||
    (!joinsBeyondStuds(hover.placement) && roadNeedsAttention(view.snap?.partners ?? NO_PARTNERS))
  );
}

function heldByStuds({ kind, partnerKinds }: HoverMateCount): boolean {
  return kind.stud || partnerKinds.some((partner) => partner.stud);
}

function joinsBeyondStuds(placement: PlacementHover | null): boolean {
  if (placement === null) return false;
  return (
    fittedBridges(placement.bridges) > 0 ||
    joined(placement.mates).some((mate) => !heldByStuds(mate))
  );
}

const NO_PARTNERS: ReadonlyArray<RoadPartnerInput> = [];
const ANOTHER_PIECE = "another piece";

function roadNeedsAttention(partners: ReadonlyArray<RoadPartnerInput>): boolean {
  return partners.some((partner) => partner.mismatched > 0 || partner.ends > 0);
}

function shortName(catalog: ReadonlyArray<LabelledItem>, item: string | null): string {
  if (item === null) return ANOTHER_PIECE;
  const known = catalog.find((entry) => entry.id === item);
  return (known?.shortLabel ?? known?.label ?? item).replaceAll("_", " ");
}

function partnerNames(
  catalog: ReadonlyArray<LabelledItem>,
  partners: ReadonlyArray<RoadPartnerInput>,
): string {
  const names = [...new Set(partners.map((partner) => shortName(catalog, partner.item)))];
  const [first, second] = names;
  if (first === undefined) return ANOTHER_PIECE;
  if (second === undefined) return first;
  return names.length === 2 ? `${first} and ${second}` : `${first} and ${names.length - 1} more`;
}

function cellsOf(
  partners: ReadonlyArray<RoadPartnerInput>,
  count: (partner: RoadPartnerInput) => number,
): number {
  return partners.reduce((sum, partner) => sum + count(partner), 0);
}

function stepText(partners: ReadonlyArray<RoadPartnerInput>): string {
  const stepped = partners.filter((partner) => partner.stepped > 0);
  if (stepped.length === 0) return ", level with it";
  const rises = new Set(stepped.map((partner) => partner.stepPlates));
  const [only] = rises;
  if (rises.size !== 1 || only === null || only === undefined) return ", at a step";
  const amount = Math.abs(only) === 1 ? "a plate" : plates(Math.abs(only));
  return `, its edge ${amount} ${only > 0 ? "higher" : "lower"}`;
}

function roadLines(view: PlacementView): PlacementLine[] {
  const partners = view.snap?.partners ?? NO_PARTNERS;
  const { catalog } = view;
  const lines: PlacementLine[] = [];
  const mismatched = partners.filter((partner) => partner.mismatched > 0);
  if (mismatched.length > 0) {
    const cells = cellsOf(mismatched, (partner) => partner.mismatched);
    lines.push(
      line(
        "road-issue",
        `Road edge doesn't line up with ${partnerNames(catalog, mismatched)} on ${counted(cells, STUD)}: another width or curb`,
      ),
    );
  }
  const ended = partners.filter((partner) => partner.ends > 0);
  if (ended.length > 0) {
    const cells = cellsOf(ended, (partner) => partner.ends);
    lines.push(
      line(
        "road-issue",
        `Road or sidewalk dead-ends against ${partnerNames(catalog, ended)} on ${counted(cells, STUD)}`,
      ),
    );
  }
  const continued = partners.filter((partner) => partner.continues > 0);
  if (continued.length > 0) {
    const cells = cellsOf(continued, (partner) => partner.continues);
    lines.push(
      line(
        "road",
        `Road or sidewalk continues into ${partnerNames(catalog, continued)} on ${counted(cells, STUD)}`,
      ),
    );
  }
  const flush = partners.filter(
    (partner) =>
      partner.continues === 0 &&
      partner.mismatched === 0 &&
      partner.ends === 0 &&
      partner.level + partner.stepped > 0,
  );
  if (flush.length > 0) {
    const cells = cellsOf(flush, (partner) => partner.level + partner.stepped);
    lines.push(
      line(
        "road",
        `Flush with ${partnerNames(catalog, flush)} along ${counted(cells, STUD)}${stepText(flush)}`,
      ),
    );
  }
  return lines;
}

function heldLines(hover: PlacementHoverInput, tone: PlacementTone): PlacementLine[] {
  const { placement } = hover;
  if (hover.waiting) return [line("waiting", hover.waiting)];
  if (tone === "pending") return [line("pending", FINDING_A_FIT)];
  if (placement) return placementLines(hover, placement);
  return hover.refusal === null ? [] : [line("refusal", hover.refusal)];
}

function loadingFeedback(view: PlacementView, pendingItem: string): PlacementFeedback {
  const queued = view.queuedPlacement;
  const loading = line("loading", `Loading ${itemLabel(view.catalog, pendingItem)}…`);
  return {
    tone: "waiting",
    mode: chosenMode(view),
    lines: queued ? [line("queued", queuedText(queued)), loading] : [loading],
  };
}

export function railDetail(couples: RailCoupling | null): string {
  if (couples === null) return "follows the rails";
  return couples.end === "rear"
    ? `couples behind ${couples.train}`
    : `couples in front of ${couples.train}`;
}

function ridesRails(hover: PlacementHoverInput): boolean {
  return hover.onRails === true;
}

function railTone(hover: PlacementHoverInput): PlacementTone {
  if (hover.waiting) return "waiting";
  return hover.refusal === null ? "fits" : "refused";
}

function railLines(hover: PlacementHoverInput): PlacementLine[] {
  if (hover.waiting) return [line("waiting", hover.waiting)];
  if (hover.refusal !== null) return [line("refusal", hover.refusal)];
  const couples = hover.couples ?? null;
  return [
    line("rails", couples === null ? ON_THE_RAILS : `${ON_THE_RAILS}, ${railDetail(couples)}`),
  ];
}

function hoverTone(view: PlacementView, hover: PlacementHoverInput): PlacementTone {
  return ridesRails(hover) ? railTone(hover) : heldTone(view, hover);
}

export function pickFailureText({ name }: PickCue): string {
  return `${name} can't be loaded`;
}

function pickFeedback(view: PlacementView, cue: PickCue): PlacementFeedback {
  if (cue.failed) {
    return {
      tone: "refused",
      mode: chosenMode(view),
      lines: [line("refusal", pickFailureText(cue))],
    };
  }
  return {
    tone: "waiting",
    mode: chosenMode(view),
    lines: [line("loading", `Loading ${cue.name}…`)],
  };
}

function feedbackOf(view: PlacementView): PlacementFeedback | null {
  const cue = view.pickCue ?? null;
  if (cue !== null) return pickFeedback(view, cue);
  const group = heldGroup(view);
  if (group) return groupFeedback(view, group);
  if (view.mode === PLACE_MODE && view.pendingItem !== null) {
    return loadingFeedback(view, view.pendingItem);
  }
  const hover = heldHover(view);
  if (!hover) return null;
  const tone = hoverTone(view, hover);
  const lands = tone === "fits" || tone === "mates" || tone === "warns";
  const riding = ridesRails(hover);
  const lines = riding ? railLines(hover) : heldLines(hover, tone);
  if (lands && !riding) lines.push(...roadLines(view));
  if (hover.streetFacing) lines.push(line("street", streetText(hover.streetFacing)));
  const plan = hover.plan ?? NO_HELD_PLAN_HINTS;
  if (tone !== "refused" && tone !== "pending" && plan.length > 0) {
    lines.push(line("plan", heldPlanText(plan)));
  }
  const vehicleIssue = view.heldVehicleIssue ?? null;
  if (vehicleIssue !== null) {
    lines.push(
      line(
        "rails",
        view.heldVehicleRuns
          ? `Runs on the rails, but ${vehicleIssue}`
          : `Won't run on the rails: ${vehicleIssue}`,
      ),
    );
  }
  const trackRoom = hover.trackRoom ?? null;
  const roomText = trackRoom === null || !lands ? null : trackRoomText(trackRoom);
  if (roomText !== null) lines.push(line("plan", roomText));
  const offPlanTable = trackRoom !== null && trackRoomWarns(trackRoom);
  if (hover.pastStage === true && lands && !offPlanTable) lines.push(line("stage", PAST_STAGE));
  const queued = view.queuedPlacement;
  if (queued) lines.push(line("queued", queuedText(queued)));
  const onTime = lines.filter((placementLine) => !showsLate(placementLine));
  return { tone, mode: shownMode(view), lines: [...onTime, ...lines.filter(showsLate)] };
}

export interface SelectionJoinsView {
  readonly joined: boolean;
  readonly lines: ReadonlyArray<string>;
}

export interface SelectedTrack {
  readonly ends: number;
  readonly joins: number;
  readonly partners: ReadonlyArray<string>;
}

const NOT_JOINED = "Not joined to anything";

function namesText(names: ReadonlyArray<string>): string | null {
  const [first, second] = names;
  if (first === undefined) return null;
  if (second === undefined) return first;
  return names.length === 2 ? `${first} and ${second}` : `${first} and ${names.length - 1} more`;
}

export function selectionJoins(
  mates: ReadonlyArray<HoverMateCount>,
  track: SelectedTrack,
): SelectionJoinsView {
  const met = joined(mates);
  const mateTexts = mateLines(met, true);
  const lead = mateTexts.length > 1 ? [jointsText(distinctJoints(met))] : [];
  const names = namesText(track.partners);
  const trackTexts =
    track.ends === 0
      ? []
      : [`${trackJoinsText(track.joins, track.ends)}${names === null ? "" : ` · ${names}`}`];
  const meets = [...lead, ...mateTexts.map(lineText), ...trackTexts];
  const isJoined = met.length > 0 || track.joins > 0;
  return { joined: isJoined, lines: isJoined ? meets : [NOT_JOINED, ...meets] };
}

export function showsLate(placementLine: PlacementLine): boolean {
  const { kind } = placementLine;
  return kind === "pending" || kind === "waiting" || kind === "loading";
}

export function badgeText(badge: BadgeCount): string {
  return `${badge.connectors} ${badge.badge}`;
}

export function lineText(placementLine: PlacementLine): string {
  if (placementLine.badges.length === 0) return placementLine.text;
  return `${placementLine.text} (${placementLine.badges.map(badgeText).join(", ")})`;
}

function hitBox(hit: HoverRefusalHit): WorldBox | null {
  const bottom = Math.max(hit.placedBottomLdu, hit.heldBottomLdu);
  const top = Math.min(hit.placedTopLdu, hit.heldTopLdu);
  if (!(bottom < top)) return null;
  return {
    minX: hit.cellX * STUD_LDU,
    minY: bottom,
    minZ: hit.cellZ * STUD_LDU,
    maxX: (hit.cellX + 1) * STUD_LDU,
    maxY: top,
    maxZ: (hit.cellZ + 1) * STUD_LDU,
  };
}

const NO_BLOCKERS: ReadonlyArray<WorldBox> = [];

export function ghostVerdict(
  view: PlacementView,
  blockers: ReadonlyArray<WorldBox> = NO_BLOCKERS,
): GhostVerdict | null {
  const group = heldGroup(view);
  if (group) {
    const placement = groupPlacement(group);
    const precise = (placement?.mode ?? chosenMode(view)) === "precise";
    const shownBlockers = group.refusal === null ? NO_BLOCKERS : blockers;
    const placed = placementTone({ refusal: group.refusal, placement });
    if (placed === "pending" || placed === "waiting") {
      return { tone: null, hit: null, blockers: NO_BLOCKERS, precise };
    }
    const tone = warnedTone(placed, groupPlan(group).length > 0 || seamShort(placement));
    return { tone, hit: null, blockers: shownBlockers, precise };
  }
  const { hover } = view;
  if (view.mode !== PLACE_MODE || hover === null || view.fillDraft !== null) return null;
  const precise = shownMode(view) === "precise";
  const tone = hoverTone(view, hover);
  if (view.ghostSettled || tone === "pending" || tone === "waiting") {
    return { tone: null, hit: null, blockers: NO_BLOCKERS, precise };
  }
  const hit =
    hover.placement?.accepted === false && !ridesRails(hover) ? hover.placement.hit : null;
  return {
    tone,
    hit: hit ? hitBox(hit) : null,
    blockers: tone === "refused" ? blockers : NO_BLOCKERS,
    precise,
  };
}

function sameBox(a: WorldBox | null, b: WorldBox | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.minX === b.minX &&
    a.minY === b.minY &&
    a.minZ === b.minZ &&
    a.maxX === b.maxX &&
    a.maxY === b.maxY &&
    a.maxZ === b.maxZ
  );
}

function sameBoxes(a: ReadonlyArray<WorldBox>, b: ReadonlyArray<WorldBox>): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!sameBox(a[i] ?? null, b[i] ?? null)) return false;
  }
  return true;
}

export function sameVerdict(a: GhostVerdict | null, b: GhostVerdict | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.tone === b.tone &&
    a.precise === b.precise &&
    sameBox(a.hit, b.hit) &&
    sameBoxes(a.blockers, b.blockers)
  );
}
