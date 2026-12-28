import type { Reason } from "@brr/schema/outcome";
import { STUD_LDU, type PlaneStuds } from "@brr/math";
import type { PieceKind } from "@brr/schema/bundle";
import { MAX_FILL_TILES, fillGridText, type FillView } from "../edit/fill-tool.ts";
import type {
  BoxRule,
  EditorSnapshot,
  FillResult,
  GestureView,
  SelectKinds,
  SelectionFilter,
  SelectionTally,
  SelectionView,
} from "../edit/editor.ts";
import type { TrackRoom } from "../edit/track-drawing.ts";
import { trackRoomText, trackRoomWarns } from "../edit/track-room-text.ts";
import {
  blueprintShortfallOf,
  replacedKindsOf,
  type TrackPieceView,
  type TrackView,
} from "../edit/track-edit-session.ts";
import type { TrackLowClearanceView, TrackUnsupportedView } from "../edit/track-world.ts";
import { heldItem, type HeldItemView } from "../edit/held-item.ts";
import { heldPlanText, type HeldPlanHint } from "../edit/held-plan-hint.ts";
import type { LeftJoinView } from "../edit/placement-hover.ts";
import type { TablePress } from "../edit/table-tool.ts";
import {
  itemLabel,
  leftJoins,
  lineText,
  pickFailureText,
  placementFeedback,
  queuedText,
  railDetail,
  showsLate,
  type PickCue,
  type PlacementFeedback,
  type PlacementLine,
  type PlacementTone,
} from "../edit/placement-feedback.ts";
import { effectivePlacementMode, otherPlacementMode } from "../edit/placement-mode.ts";
import { cmText, studsText } from "../edit/size-labels.ts";
import type {
  HeldShortfall,
  JoinWithheld,
  TrackBlock,
  TrackDragView,
  TrackRefusal,
} from "../edit/track-drawing.ts";
import { reasonText } from "../outcomes/reason-text.ts";
import { builderName } from "../outcomes/builder-name.ts";
import { countedNoun, placedNoun } from "../outcomes/count-nouns.ts";
import { TRACK_REASON } from "../edit/track-reasons.ts";
import type { NoFit } from "../edit/smart-run.ts";
import { noFitText } from "../edit/track-drag.ts";
import type {
  InLineGap,
  TrackChoicePiece,
  TrackChoiceView,
  TrackExtendView,
  UnjoinedEndView,
} from "../edit/track-extension.ts";
import { underWay, type PlaySnapshot } from "../play/train-play.ts";
import type { NamedPieceCount, PieceCount, RailMismatch } from "../edit/track-drag.ts";
import { mixedRailText } from "../edit/mixed-rails.ts";
import type { ShellMode } from "./shell-mode.ts";
import type { ViewMode } from "../camera/view-camera.ts";
import type { NoteToolView } from "../notes/note-edit-session.ts";
import type { NoteToolKind } from "../notes/note-tool.ts";
import type { SmartSkip } from "../edit/track-drag.ts";
import { commandEnabled, commandSpec, type CommandId } from "./editor-commands.ts";

export type ToolTone = "idle" | "select" | "place" | "track" | "play" | "caution" | "warn";

export type ToolHint =
  | { readonly kind: "key"; readonly command: CommandId; readonly text: string }
  | { readonly kind: "gesture"; readonly gesture: string; readonly text: string }
  | { readonly kind: "hold-alt"; readonly text: string; readonly held: boolean };

export interface ToolSpeech {
  readonly verdict: string | null;
  readonly turn: string | null;
}

interface PlaceSpeechView {
  readonly busy: boolean;
  readonly waiting: string | null;
  readonly speech: ToolSpeech | null;
}

interface HintBody {
  readonly tone: ToolTone;
  readonly title: string;
  readonly detail: string | null;
  readonly spot?: string;
  readonly hints: ReadonlyArray<ToolHint>;
}

export interface ToolHintView extends HintBody, PlaceSpeechView {}

type HintView = HintBody & Partial<PlaceSpeechView>;

const UNSPOKEN: PlaceSpeechView = { busy: false, waiting: null, speech: null };

const DEGREES_PER_QUARTER_TURN = 90;
const STOPPED_TITLE = "The editor stopped: reload the page to reopen the world from its last save";
const OPENING_DETAIL = "look around while it opens; editing starts once every placed model is in";

function key(command: CommandId, text: string): ToolHint {
  return { kind: "key", command, text };
}

function gesture(name: string, text: string): ToolHint {
  return { kind: "gesture", gesture: name, text };
}

function holdAlt(text: string, held: boolean): ToolHint {
  return { kind: "hold-alt", text, held };
}

const MODE_NAMES = { assist: "Magnetic", precise: "Precise" } as const;

function counted(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

export function tallyText(tally: SelectionTally): string {
  const parts = [
    tally.models > 0
      ? countedNoun(tally.models, placedNoun(tally.models, tally.looseParts ?? 0))
      : null,
    tally.pieces > 0 ? counted(tally.pieces, "track piece", "track pieces") : null,
    tally.trains > 0 ? counted(tally.trains, "train", "trains") : null,
  ].filter((part) => part !== null);
  return parts.length === 0 ? counted(0, "model", "models") : parts.join(" and ");
}

function oneItem({ primary, members }: SelectionView): boolean {
  return members.every((member) => member.item === primary.item);
}

function tablePressText(press: TablePress | null): string {
  if (press === null || press === "draw") return "draw";
  return press === "move" ? "move" : "resize";
}

function tablePressTarget(press: TablePress | null, table: number | null): string {
  const text = tablePressText(press);
  return table === null || text === "draw" ? text : `${text} table ${table}`;
}

function tableStopText(table: number | null): string | null {
  return table === null ? null : `stops at table ${table}`;
}

function opensNote(joins: number): string | null {
  return joins > 0 ? `opens ${counted(joins, "join", "joins")}` : null;
}

function opensText(joins: number): string {
  const note = opensNote(joins);
  return note === null ? "" : ` · ${note}`;
}

const BOX_RULE_TEXT: Readonly<Record<BoxRule, string>> = {
  inside: "fully inside",
  touching: "touching the box",
  side: "past the line",
};

const PICK_TEXT: Readonly<Record<SelectKinds, string>> = {
  everything: "",
  track: "Picking only track",
  models: "Picking only models",
};

export function selectionFilterText(filter: SelectionFilter): string | null {
  const parts = [
    PICK_TEXT[filter.kinds],
    filter.shape === "side" ? "drag from a line toward the side to take" : "",
  ].filter((part) => part !== "");
  if (parts.length === 0) return null;
  const text = parts.join(" · ");
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

export function checksHeldWarning(snapshot: EditorSnapshot): string | null {
  const held = snapshot.gesture;
  const { hover } = snapshot;
  if (held?.kind === "move" || held?.kind === "paste") {
    if (held.refusal !== null || held.plan.length === 0) return null;
    const moved = held.kind === "move" ? "Moved" : "Pasted";
    const track = held.models === 0 && held.trains === 0 ? "laid track" : tallyText(held);
    return `${moved} ${track} ${heldPlanText(held.plan)}`;
  }
  if (held !== null || hover === null || hover.refusal !== null || hover.plan.length === 0) {
    return null;
  }
  return `Held here, it ${heldPlanText(hover.plan)}`;
}

function planText(plan: ReadonlyArray<HeldPlanHint>): string {
  return plan.length === 0 ? "" : ` · ${heldPlanText(plan)}`;
}

function hintTone(tone: PlacementTone | undefined, fits: ToolTone): ToolTone {
  if (tone === "refused") return "warn";
  return tone === "warns" ? "caution" : fits;
}

function trackEnds(joins: number): string {
  return counted(joins, "track end", "track ends");
}

function joinsText(joins: number): string {
  return joins > 0 ? ` · joins ${trackEnds(joins)}` : "";
}

function pasteDetail(
  trackJoins: number,
  plan: ReadonlyArray<HeldPlanHint>,
  mixedRails: RailMismatch | null,
): string | null {
  const parts = trackJoins > 0 ? [`Joins ${trackEnds(trackJoins)}`] : [];
  if (mixedRails !== null) parts.push(mixedRailText(mixedRails));
  if (plan.length > 0) parts.push(heldPlanText(plan));
  return parts.length === 0 ? null : parts.join(" · ");
}

function leavesNote(leaves: ReadonlyArray<LeftJoinView>): string | null {
  const left = leftJoins(leaves);
  return left === null ? null : `unjoins from ${left.names}`;
}

function leavesText(leaves: ReadonlyArray<LeftJoinView>): string {
  const note = leavesNote(leaves);
  return note === null ? "" : ` · ${note}`;
}

function selectionJoinsText(snapshot: EditorSnapshot): string {
  return `${opensText(snapshot.selectionOpensJoins)}${leavesText(snapshot.selectionLeaves)}`;
}

function selectionJoinsNote(snapshot: EditorSnapshot): string | null {
  const notes = [opensNote(snapshot.selectionOpensJoins), leavesNote(snapshot.selectionLeaves)];
  return notes.filter((note) => note !== null).join(" · ") || null;
}

function ridersText(riders: number | undefined): string {
  return riders === undefined ? "" : `, +${riders} on it`;
}

function gestureView(drag: GestureView, snapshot: EditorSnapshot): HintView {
  const tone = placementFeedback(snapshot)?.tone;
  switch (drag.kind) {
    case "box":
      return {
        tone: "select",
        title: drag.rule === "side" ? "Select one side" : "Box select",
        detail: `${tallyText(drag)} ${BOX_RULE_TEXT[drag.rule]}`,
        hints: [gesture("Release", "select them"), key("cancel", "cancel")],
      };
    case "move":
      return {
        tone: hintTone(tone, drag.mixedRails?.mixedSystems ? "caution" : "select"),
        title: `Moving ${tallyText(drag)}${ridersText(drag.riders)}`,
        detail:
          drag.refusal ??
          `by ${drag.dx / STUD_LDU}, ${drag.dz / STUD_LDU} studs${joinsText(drag.trackJoins)}${drag.mixedRails ? ` · ${mixedRailText(drag.mixedRails)}` : ""}${opensText(drag.opensJoins)}${leavesText(drag.leaves)}${planText(drag.plan)}`,
        hints: [
          gesture(
            "Release",
            drag.waiting ? "drop when ready" : drag.refusal === null ? "drop" : "leave it",
          ),
          key("rotate", "rotate"),
          ...(drag.riders !== undefined
            ? [gesture("Ctrl- or Cmd-drag", "leave what's on it")]
            : []),
          key("cancel", "cancel"),
        ],
      };
    case "paste": {
      const title = `Pasting ${tallyText(drag)}`;
      const cursor = cursorText(snapshot);
      const found = drag.refusal ?? pasteDetail(drag.trackJoins, drag.plan, drag.mixedRails);
      const drop = drag.waiting
        ? "drop when ready"
        : drag.refusal !== null
          ? clickText("refused")
          : cursor === null
            ? "drop"
            : "drop here";
      return {
        tone: hintTone(tone, drag.mixedRails?.mixedSystems ? "caution" : "place"),
        title,
        detail: [cursor, found].filter((part) => part !== null).join(" · ") || null,
        ...pasteSpeech(snapshot, drag, title, found),
        hints: [
          ...(cursor === null
            ? [gesture("Click", drop)]
            : [key("cursor-commit", drop), key("cursor-forward", "move")]),
          key("rotate", "rotate"),
          key("cancel", "cancel"),
        ],
      };
    }
    case "train": {
      const drops = drag.onRails && drag.refusal === null;
      return {
        tone: drag.refusal === null ? "select" : "warn",
        title: `Moving ${tallyText(drag)}`,
        detail: drag.refusal ?? (drag.onRails ? railDetail(drag.couples) : null),
        hints: [
          gesture("Release", drops ? (drag.couples ? "couple" : "drop") : "leave it"),
          key("rotate", "turn round"),
          key("cancel", "cancel"),
        ],
      };
    }
    default: {
      const unhandled: never = drag;
      throw new Error(`unhandled gesture ${String(unhandled)}`);
    }
  }
}

const LAYOUT_CHANGED = "layout changed, draw again";

export const TOO_STEEP = "too steep";

const NO_EXACT_JOIN = "no exact join";

const MODULE_SHIFTS: ReadonlySet<string> = new Set([
  TRACK_REASON.moduleAhead,
  TRACK_REASON.moduleBehind,
  TRACK_REASON.moduleLeft,
  TRACK_REASON.moduleRight,
  TRACK_REASON.moduleHigher,
  TRACK_REASON.moduleLower,
  TRACK_REASON.moduleTurned,
]);

export function noExactJoinText(miss: ReadonlyArray<Reason>): string {
  if (miss.length === 0) return NO_EXACT_JOIN;
  const said: string[] = [];
  const shifts: string[] = [];
  for (const reason of miss) {
    if (MODULE_SHIFTS.has(reason.code)) shifts.push(reasonText(reason));
    else said.push(reasonText(reason));
  }
  if (shifts.length > 0) said.push(`move the module ${shifts.join(" and ")} to join there`);
  return `${NO_EXACT_JOIN}: ${said.join("; ")}`;
}

const SEARCH_TIMED_OUT = "search timed out";

function pieces(count: number): string {
  return counted(count, "piece", "pieces");
}

const SMART_TRACK = "Smart track";

function smartSaid(reason: string): string {
  return `${SMART_TRACK}: ${reason}`;
}

function smartHint(on: boolean): ToolHint {
  return key("toggle-smart-track", `${SMART_TRACK}: ${on ? "on" : "off"}`);
}

function smartKeyText(): string {
  return commandSpec("toggle-smart-track").keys[0]?.key.toUpperCase() ?? "";
}

function smartSkipText(skip: SmartSkip): string {
  switch (skip.kind) {
    case "off":
      return `${SMART_TRACK} is off (${smartKeyText()})`;
    case "model":
      return `this track is part of ${skip.label}, so ${SMART_TRACK} won't cut it`;
    default: {
      const unhandled: never = skip;
      throw new Error(`unhandled smart skip ${String(unhandled)}`);
    }
  }
}

function withSmartSkip(
  reason: string | null,
  block: TrackBlock | null,
  skip: SmartSkip | null,
): string | null {
  if (skip === null || block?.code !== TRACK_REASON.crossesPiece) return reason;
  const said = smartSkipText(skip);
  return reason === null ? said : `${reason}; ${said}`;
}

function replacedText(replaces: number, newOpenEnds: number): string {
  const replaced = `replaces ${pieces(replaces)}`;
  return newOpenEnds > 0 ? `${replaced} · ${counted(newOpenEnds, "end", "ends")} open` : replaced;
}

function blockedJoinText(block: TrackBlock | null): string {
  return block === null ? "join blocked" : `the join ${reasonText(block)}`;
}

function withheldJoinText(withheld: JoinWithheld, block: TrackBlock | null): string {
  switch (withheld) {
    case "unsupported":
      return blockedJoinText(block);
    case "pending":
      return "studs still checking";
    default: {
      const unhandled: never = withheld;
      throw new Error(`unhandled withheld join ${String(unhandled)}`);
    }
  }
}

function unsupportedText({ pieces: count, block }: TrackUnsupportedView): string {
  const on =
    block?.code === TRACK_REASON.runsInto || block?.code === TRACK_REASON.onStudlessTop
      ? block.subjects[0]?.name
      : undefined;
  return `${pieces(count)} unsupported${on === undefined ? "" : ` on ${builderName(on)}`}`;
}

export function lowClearanceText({ train, needPlates, hasPlates }: TrackLowClearanceView): string {
  return `too low: ${train} needs ${needPlates} plates, has ${hasPlates}`;
}

function noted(shown: Omit<HintView, "hints">, note: string): Omit<HintView, "hints"> {
  return { ...shown, detail: shown.detail === null ? note : `${shown.detail}; ${note}` };
}

function withPreview(shown: Omit<HintView, "hints">, track: TrackView): Omit<HintView, "hints"> {
  const { preview } = track;
  if (!preview) return shown;
  let out = shown;
  if (preview.unsupported > 0) {
    const unsupported = { pieces: preview.unsupported, block: preview.block, tilted: 0 };
    out = cautioned(out, `would lay ${unsupportedText(unsupported)}`);
  }
  if (preview.piers > 0) {
    const under = pieces(preview.piers);
    out = track.height.buildPiers
      ? noted(out, `builds piers under ${under}`)
      : cautioned(out, `leaves ${under} for your own piers`);
  }
  return out;
}

function cautioned(shown: Omit<HintView, "hints">, warning: string): Omit<HintView, "hints"> {
  return {
    ...shown,
    tone: shown.tone === "warn" ? "warn" : "caution",
    detail: shown.detail === null ? warning : `${shown.detail}; ${warning}`,
  };
}

type TableFitCounts = Pick<TrackView, "overhangs" | "seams" | "room">;

function withRoom(shown: Omit<HintView, "hints">, room: TrackRoom | null): Omit<HintView, "hints"> {
  if (room === null) return shown;
  const text = trackRoomText(room);
  if (text === null) return shown;
  return trackRoomWarns(room) ? cautioned(shown, text) : noted(shown, text);
}

function withTableFit(
  shown: Omit<HintView, "hints">,
  { overhangs, seams, room }: TableFitCounts,
): Omit<HintView, "hints"> {
  const overhanging =
    overhangs === 0 ? shown : cautioned(shown, `${pieces(overhangs)} would overhang the tables`);
  const seamed =
    seams === 0 ? overhanging : cautioned(overhanging, `${pieces(seams)} would cross a seam`);
  return withRoom(seamed, room);
}

function withHangs(shown: Omit<HintView, "hints">, hangs: number): Omit<HintView, "hints"> {
  if (hangs === 0) return shown;
  return cautioned(
    shown,
    `${pieces(hangs)} would hang off the edge of what's under ${hangs === 1 ? "it" : "them"}`,
  );
}

function withLaidOverhangs(
  shown: Omit<HintView, "hints">,
  overhangs: number,
): Omit<HintView, "hints"> {
  if (overhangs === 0) return shown;
  return cautioned(shown, `${counted(overhangs, "piece overhangs", "pieces overhang")} the tables`);
}

function fitText(noFit: NoFit, fitMiss: ReadonlyArray<Reason>): string {
  const said = noFitText(noFit);
  return fitMiss.length === 0
    ? said
    : `${said}: ${fitMiss.map((miss) => reasonText(miss)).join("; ")}`;
}

function smartDetail(
  detail: string | null,
  replacing: string | null,
  noFit: NoFit | null,
  fitMiss: ReadonlyArray<Reason>,
): string | null {
  const parts = [detail, replacing, noFit === null ? null : smartSaid(fitText(noFit, fitMiss))];
  const shown = parts.filter((part): part is string => part !== null);
  return shown.length === 0 ? null : shown.join("; ");
}

const PIECE_KIND_NOUNS: Readonly<Record<PieceKind, readonly [string, string]>> = {
  straight: ["straight", "straights"],
  curve: ["curve", "curves"],
  switch: ["switch", "switches"],
  crossing: ["crossing", "crossings"],
};

const PIECE_KIND_ORDER = Object.keys(PIECE_KIND_NOUNS);

function byKind<T extends PieceCount>(counts: ReadonlyArray<T>): ReadonlyArray<T> {
  return counts.toSorted(
    (a, b) => PIECE_KIND_ORDER.indexOf(a.kind) - PIECE_KIND_ORDER.indexOf(b.kind),
  );
}

function kindText({ kind, count }: PieceCount): string {
  const [one, many] = PIECE_KIND_NOUNS[kind];
  return counted(count, one, many);
}

function namedText({ kind, part, count }: NamedPieceCount): string {
  const [one, many] = PIECE_KIND_NOUNS[kind];
  return count === 1 ? `${one} ${part}` : `${count} ${many} ${part}`;
}

function listText(items: ReadonlyArray<string>): string {
  const last = items.at(-1) ?? "";
  return items.length < 2 ? last : `${items.slice(0, -1).join(", ")} and ${last}`;
}

function layingTitle({ smart, pieces: count }: TrackDragView): string {
  if (smart === null) return `Laying ${pieces(count)}`;
  const named = byKind(smart.inserted).map(namedText);
  return `Laying ${listText([...named, ...byKind(smart.leads).map(kindText)])}`;
}

function replacingText({ smart, replaces, mixedJoins }: TrackDragView): string | null {
  const mixed = mixedJoins.map(mixedRailText);
  if (smart === null) {
    const lifted = replaces > 0 ? [replacedText(replaces, 0)] : [];
    const notes = [...lifted, ...mixed];
    return notes.length > 0 ? notes.join("; ") : null;
  }
  const lifted = `replaces ${listText(byKind(smart.lifted).map(kindText))}`;
  return [lifted, ...smart.mismatched.map(mixedRailText), ...mixed].join("; ");
}

function dragView(drag: TrackDragView, fit: TableFitCounts): Omit<HintView, "hints"> {
  const title = layingTitle(drag);
  const refused = "Nothing to lay";
  const replacing = replacingText(drag);
  const { noFit, fitMiss } = drag;
  switch (drag.closure) {
    case "exact":
      return withTableFit(
        { tone: "track", title, detail: smartDetail("joins exactly", replacing, noFit, fitMiss) },
        fit,
      );
    case "impossible":
      return { tone: "warn", title: refused, detail: noExactJoinText(fitMiss) };
    case "blocked":
      if (drag.withheld) return withheldDragView(drag, drag.withheld, title, refused, fit);
      return {
        tone: "warn",
        title: refused,
        detail: withSmartSkip(
          noFit === null ? blockedJoinText(drag.blocked) : smartSaid(fitText(noFit, fitMiss)),
          drag.blocked,
          drag.smartSkip,
        ),
      };
    case "limit":
      return { tone: "warn", title: refused, detail: SEARCH_TIMED_OUT };
    case "too-steep":
      return { tone: "warn", title: refused, detail: TOO_STEEP };
    case "pending":
      return withheldDragView(drag, "pending", title, refused, fit);
    case null:
      if (drag.blocked && drag.pieces === 0) {
        return {
          tone: "warn",
          title: refused,
          detail: withSmartSkip(reasonText(drag.blocked), drag.blocked, drag.smartSkip),
        };
      }
      if (drag.blocked) {
        const stops = `stops short: ${reasonText(drag.blocked)}`;
        const detail = withSmartSkip(
          smartDetail(stops, replacing, noFit, fitMiss),
          drag.blocked,
          drag.smartSkip,
        );
        return withTableFit({ tone: "warn", title, detail }, fit);
      }
      return withTableFit(
        { tone: "track", title, detail: smartDetail(null, replacing, noFit, fitMiss) },
        fit,
      );
    default: {
      const unhandled: never = drag.closure;
      throw new Error(`unhandled closure ${String(unhandled)}`);
    }
  }
}

function withheldDragView(
  drag: TrackDragView,
  withheld: JoinWithheld,
  title: string,
  refused: string,
  fit: TableFitCounts,
): Omit<HintView, "hints"> {
  const reason = withheldJoinText(withheld, drag.blocked);
  return drag.pieces === 0
    ? { tone: "warn", title: refused, detail: reason }
    : withTableFit({ tone: "warn", title, detail: `${reason}; end left open` }, fit);
}

export function refusedLayerText(block: TrackBlock | null): string {
  return block === null ? "the layer is locked or hidden" : reasonText(block);
}

function releaseView(track: TrackView): Omit<HintView, "hints"> | null {
  const block = track.lastBlock;
  switch (track.lastCommit) {
    case "refused-impossible":
      return { tone: "warn", title: "Nothing laid", detail: noExactJoinText(track.lastFitMiss) };
    case "refused-blocked":
      return {
        tone: "warn",
        title: "Nothing laid",
        detail: withSmartSkip(
          track.lastNoFit === null
            ? blockedJoinText(block)
            : smartSaid(fitText(track.lastNoFit, track.lastFitMiss)),
          block,
          track.lastSmartSkip,
        ),
      };
    case "refused-limit":
      return { tone: "warn", title: "Nothing laid", detail: SEARCH_TIMED_OUT };
    case "refused-too-steep":
      return { tone: "warn", title: "Nothing laid", detail: TOO_STEEP };
    case "refused-changed":
      return { tone: "warn", title: "Nothing laid", detail: LAYOUT_CHANGED };
    case "refused-layer":
      return { tone: "warn", title: "Nothing laid", detail: refusedLayerText(block) };
    case "refused-piers":
      return { tone: "warn", title: "Nothing laid", detail: "piers can't be built" };
    case "laid":
    case "joined":
    case null:
      return laidView(track, block);
    case "switch-straight":
    case "switch-branching":
      return null;
    default: {
      const unhandled: never = track.lastCommit;
      throw new Error(`unhandled commit ${String(unhandled)}`);
    }
  }
}

function joinRefusalText(refusal: TrackRefusal, blocked: TrackBlock | null): string {
  switch (refusal) {
    case "impossible":
      return NO_EXACT_JOIN;
    case "blocked":
      return blockedJoinText(blocked);
    case "limit":
      return SEARCH_TIMED_OUT;
    case "too-steep":
      return TOO_STEEP;
    case "pending":
      return "studs still checking";
    default: {
      const unhandled: never = refusal;
      throw new Error(`unhandled refusal ${String(unhandled)}`);
    }
  }
}

function inLineText({ straights, leftoverStuds, straightStuds }: InLineGap): string {
  const straight = `a straight is ${counted(straightStuds, "stud", "studs")}`;
  if (straights === 0) return `shorter than a straight: ${straight}`;
  const whole = `${straights} ${straights === 1 ? "straight" : "straights"}`;
  return `${counted(leftoverStuds, "stud", "studs")} more than ${whole}, and ${straight}`;
}

export function unjoinedText(unjoined: UnjoinedEndView): string {
  const { inLine } = unjoined;
  if (inLine && unjoined.refusal === "impossible") {
    return `end ${counted(inLine.studs, "stud", "studs")} ahead in line: ${inLineText(inLine)}`;
  }
  const studs = counted(Math.round(unjoined.studs), "stud", "studs");
  return `end ${studs} ahead: ${joinRefusalText(unjoined.refusal, unjoined.blocked)}`;
}

function extendTitle(choice: TrackChoiceView): string {
  switch (choice.kind) {
    case "straight":
      return "Next piece: straight";
    case "left":
      return "Next piece: curve left";
    case "right":
      return "Next piece: curve right";
    case "piece":
      return `Next piece: ${choice.piece.label}`;
    case "join":
      return `Next: join, ${pieces(choice.straights + choice.curves)}`;
    case "descent":
      return `Next: down to the table, ${pieces(choice.straights + choice.curves)}`;
    default: {
      const unhandled: never = choice;
      throw new Error(`unhandled choice ${String(unhandled)}`);
    }
  }
}

export function libraryPieceEndText({ end, ends }: Pick<TrackChoicePiece, "end" | "ends">): string {
  return `end ${end + 1} of ${ends}`;
}

const FAN_OUT =
  "every next piece would cross the track laid there: drop the next switch into this siding to fan out a yard ladder";

function extendDetail(choice: TrackChoiceView, extend: TrackExtendView): string | null {
  if (extend.fansOut) return FAN_OUT;
  if (extend.unjoined) return unjoinedText(extend.unjoined);
  if (choice.blocked) return reasonText(choice.blocked);
  if (choice.joinsEnd) return "joins exactly";
  return choice.kind === "piece" ? libraryPieceEndText(choice.piece) : null;
}

function atText({ x, z }: PlaneStuds): string {
  return `at ${studsText(x * STUD_LDU)}, ${studsText(z * STUD_LDU)} studs`;
}

function extendView(
  extend: TrackExtendView,
  released: Omit<HintView, "hints"> | null,
  track: TrackView,
  smart: boolean,
): HintView {
  const choice = extend.choices[extend.index];
  const blocked = choice?.blocked ?? null;
  const offered: Omit<HintView, "hints"> = choice
    ? withTableFit(
        {
          tone: blocked ? "warn" : "track",
          title: `${extendTitle(choice)}${blocked ? " (blocked)" : ""}`,
          detail: extendDetail(choice, extend),
          spot: `from the end ${atText(extend.at)}`,
        },
        track,
      )
    : { tone: "track", title: "Next piece", detail: null };
  const mixed = track.extendMixedRails.map(mixedRailText);
  const shown = blocked ? offered : withPreview(offered, track);
  const offer =
    mixed.length === 0
      ? shown
      : {
          ...shown,
          detail: shown.detail === null ? mixed.join("; ") : `${shown.detail}; ${mixed.join("; ")}`,
        };
  return {
    ...(released ? withNextMixedRails(released, track.extendMixedRails) : offer),
    hints: [
      gesture("Click", "lay it"),
      key("extend-straight", "lay a straight"),
      key("extend-left", "lay a left curve"),
      key("extend-right", "lay a right curve"),
      key("extend-preview", choice?.joinsEnd ? "join" : "lay the shown piece"),
      key("next-connector", "next end"),
      key("next-track-choice", "other choices"),
      smartHint(smart),
      key("undo", "undo"),
      key("select-tool", extend.continuing ? "let go of the end" : "done"),
    ],
  };
}

function withNextMixedRails<Shown extends Omit<HintView, "hints">>(
  shown: Shown,
  mixed: ReadonlyArray<RailMismatch>,
): Shown {
  const unsaid = mixed
    .map(mixedRailText)
    .filter((text) => !(shown.detail?.includes(text) ?? false));
  if (unsaid.length === 0) return shown;
  const next = unsaid.join("; ");
  return { ...shown, detail: shown.detail === null ? next : `${shown.detail}; ${next}` };
}

const LAID_HERE = "move off it to lay another";

function outOfStepText(offJointStuds: number): string {
  const studs = studsText(offJointStuds * STUD_LDU);
  return `the other track is ${studs} ${studs === "1" ? "stud" : "studs"} out of step, so it can't join both`;
}

function shortfallText(held: TrackPieceView, shortfall: HeldShortfall): string {
  switch (shortfall.kind) {
    case "short":
      return held.shorter
        ? `too long for this straight: it's ${shortfall.straightStuds} studs and this ${held.noun} spans ${held.spanStuds}; press , for a shorter one`
        : `this straight is ${shortfall.straightStuds} studs, too short for a ${held.noun} that spans ${held.spanStuds}`;
    case "beside":
      return `would cross the other line: a ${held.noun} needs ${held.spanStuds} studs of straight along both lines`;
    case "curved":
      return noFitText("curved");
    case "ramp":
      return `this straight climbs: a ${held.noun} drops only into level track`;
    default: {
      const unhandled: never = shortfall;
      throw new Error(`unhandled shortfall ${String(unhandled)}`);
    }
  }
}

export function heldShortfallText(held: TrackPieceView): string | null {
  const { blocked, onLaid } = held;
  const shortfall = blueprintShortfallOf(held);
  return blocked?.code === TRACK_REASON.crossesPiece && shortfall && !onLaid
    ? shortfallText(held, shortfall)
    : null;
}

function heldFitText(held: TrackPieceView): string | null {
  const { blocked } = held;
  if (blocked) return heldShortfallText(held) ?? reasonText(blocked);
  if (held.replaces > 0) {
    const replaced = replacedKindsOf(held) ?? [];
    const named =
      replaced.length > 0
        ? `replaces ${listText(byKind(replaced).map(kindText))}`
        : `replaces ${pieces(held.replaces)}`;
    return held.newOpenEnds > 0
      ? `${named} · ${counted(held.newOpenEnds, "end", "ends")} open`
      : named;
  }
  return held.snapped ? "attaches exactly" : null;
}

function heldAimText({ heldAim }: TrackView, held: TrackPieceView): string | null {
  if (heldAim === null) return null;
  const { degrees, end, attachesAt } = heldAim;
  const ends = held.connectors;
  return [
    `${degrees}°`,
    ends > 1 ? libraryPieceEndText({ end, ends }) : null,
    attachesAt && atText(attachesAt),
  ]
    .filter((said) => said !== null)
    .join(", ");
}

function heldPieceView(track: TrackView, snapshot: EditorSnapshot): HintView | null {
  const held = track.held;
  if (!held) return null;
  const blocked = held.onLaid ? null : held.blocked;
  const fit = held.onLaid ? LAID_HERE : heldFitText(held);
  const outOfStep = held.offJointStuds === null ? null : outOfStepText(held.offJointStuds);
  const notes = [fit, outOfStep, held.otherBrush, ...held.mixedRails.map(mixedRailText)].filter(
    (note) => note !== null,
  );
  const shown = withHangs(
    withTableFit(
      {
        tone: blocked ? "warn" : outOfStep !== null ? "caution" : "place",
        title: `${held.onLaid ? "Laid" : "Holding"} ${held.label}`,
        detail: notes.length > 0 ? notes.join("; ") : null,
      },
      held.onLaid ? { overhangs: track.overhangs, seams: track.seams, room: null } : track,
    ),
    blocked || held.onLaid ? 0 : held.hangs,
  );
  const byKeyboard = snapshot.keyboardCursor !== null;
  const aim = byKeyboard && !track.placingPiers ? heldAimText(track, held) : null;
  const verdict =
    aim === null ? null : `${aim}. ${blocked ? "Refused: " : ""}${shown.detail ?? "Fits here"}`;
  return {
    ...shown,
    busy: byKeyboard && aim === null,
    speech: byKeyboard ? { verdict: withCursor(snapshot, verdict), turn: shown.title } : null,
    hints: [
      ...(byKeyboard
        ? [
            key(
              "cursor-commit",
              held.onLaid ? "lay another off it" : blocked ? "refused here" : "lay it here",
            ),
            key("cursor-forward", "move"),
          ]
        : [
            gesture(
              "Click",
              held.onLaid ? "lay another off it" : blocked ? "refused here" : "lay it",
            ),
          ]),
      ...(held.connectors > 1 ? [key("next-connector", "next end")] : []),
      key("flip-switch", "mirror"),
      key("rotate", "turn"),
      ...(held.resizable
        ? [key("next-track-choice", "longer"), key("previous-track-choice", "shorter")]
        : []),
      key("select-tool", "let go, keep drawing"),
    ],
  };
}

function fillingView(fill: FillView, name: string): Omit<HintView, "hints"> {
  if (fill.overLimit) {
    return {
      tone: "warn",
      title: `${fill.wanted} tiles is too many`,
      detail: `max ${MAX_FILL_TILES}`,
    };
  }
  const placing = fill.wanted - fill.refused - fill.alreadyThere;
  const skipped = [
    ...(fill.alreadyThere > 0 ? [`${fill.alreadyThere} already there`] : []),
    ...(fill.replaces > 0
      ? [`replaces ${fill.replaces} ${fill.replaces === 1 ? "plate" : "plates"}`]
      : []),
    ...(fill.refused > 0 ? [`${fill.refused} skipped`] : []),
  ];
  const detail = skipped.length > 0 ? [`${placing} to place`, ...skipped].join(", ") : null;
  return {
    tone: placing > 0 || fill.refused === 0 ? "place" : "warn",
    title: `Filling ${fill.wanted} × ${name}`,
    detail:
      fill.supportRefusalText === undefined
        ? detail
        : [fill.supportRefusalText, detail].filter((part) => part !== null).join(" · "),
  };
}

function filledView(fill: FillResult, name: string): Omit<HintView, "hints"> {
  const why = fill.reason === null ? "" : `: ${fill.reason}`;
  const skipped = fill.refused > 0 ? `${fill.refused} skipped${why}` : null;
  const there = fill.alreadyThere > 0 ? `${fill.alreadyThere} already there` : null;
  const leftBare =
    fill.leftovers && fill.leftovers.bareStuds > 0
      ? `${fill.leftovers.bareStuds} studs left bare`
      : null;
  if (fill.placed === 0 && leftBare !== null) {
    return { tone: "warn", title: "Nothing filled", detail: skipped ?? leftBare };
  }
  if (fill.placed === 0) {
    if (skipped === null && there !== null) {
      return { tone: "place", title: "Nothing to fill", detail: "all there" };
    }
    return { tone: "warn", title: "Nothing filled", detail: skipped ?? fill.reason };
  }
  const left = fill.leftovers;
  const bare = left && left.bareStuds > 0 ? `${left.bareStuds} studs left bare` : null;
  const notes = [skipped ?? there, bare].filter((note) => note !== null).join(", ") || null;
  if (left && left.other > 0) {
    return {
      tone: skipped === null && bare === null ? "place" : "warn",
      title: `Filled ${left.held} × ${name} and ${left.other} smaller ${left.other === 1 ? "plate" : "plates"}`,
      detail: notes,
    };
  }
  return {
    tone: skipped === null && bare === null ? "place" : "warn",
    title: `Filled ${fill.placed} × ${name}`,
    detail: notes,
  };
}

function withRailMismatches(
  message: Omit<HintView, "hints"> | null,
  mismatched: ReadonlyArray<RailMismatch>,
): Omit<HintView, "hints"> | null {
  if (mismatched.length === 0) return message;
  const named = mismatched.map(mixedRailText).join("; ");
  if (message === null) return { tone: "track", title: "Laid", detail: named };
  return { ...message, detail: message.detail === null ? named : `${message.detail}; ${named}` };
}

function laidView(track: TrackView, block: TrackBlock | null): Omit<HintView, "hints"> | null {
  const laid = track.lastCommit === "laid" || track.lastCommit === "joined";
  const message = laid
    ? withRailMismatches(releaseMessage(track, block), track.lastMismatched)
    : releaseMessage(track, block);
  return message !== null && laid ? withLaidOverhangs(message, track.lastOverhangs) : message;
}

function releaseMessage(
  track: TrackView,
  block: TrackBlock | null,
): Omit<HintView, "hints"> | null {
  const unsupported = track.lastUnsupported ? unsupportedText(track.lastUnsupported) : null;
  if (track.lastWithheld) {
    const withheld = withheldJoinText(track.lastWithheld, block);
    return {
      tone: "warn",
      title: track.lastCommit === null ? "Nothing laid" : "Laid, end left open",
      detail: unsupported ? `${withheld}; ${unsupported}` : withheld,
    };
  }
  if (unsupported) return { tone: "caution", title: "Laid unsupported", detail: unsupported };
  if (track.lastLowClearance) {
    return {
      tone: "caution",
      title: "Laid too low",
      detail: lowClearanceText(track.lastLowClearance),
    };
  }
  if (block === null || track.lastCommit === "joined") return null;
  const stopped = reasonText(block);
  return {
    tone: "warn",
    title: track.lastCommit === "laid" ? "Stopped short" : "Nothing laid",
    detail: withSmartSkip(
      track.lastNoFit === null
        ? stopped
        : `${stopped}; ${smartSaid(fitText(track.lastNoFit, track.lastFitMiss))}`,
      block,
      track.lastSmartSkip,
    ),
  };
}

function pickCueView(cue: PickCue): HintView {
  if (cue.failed) {
    return {
      tone: "warn",
      title: pickFailureText(cue),
      detail: null,
      hints: [key("open-palette", "another part"), key("select-tool", "cancel")],
    };
  }
  return {
    tone: "place",
    title: `Loading ${cue.name}`,
    detail: null,
    hints: [key("open-palette", "another part")],
  };
}

function loadingView(snapshot: EditorSnapshot, held: HeldItemView): HintView {
  const { queued } = held;
  return {
    tone: "place",
    title: `Loading ${itemLabel(snapshot.catalog, held.item)}`,
    detail: queued === null ? null : queuedText(queued),
    hints: [
      gesture("Click", "place once loaded"),
      key("open-palette", "another part"),
      key("select-tool", "cancel"),
    ],
  };
}

function measureDetail(snapshot: EditorSnapshot): string {
  const { hover } = snapshot;
  const cursor = hover
    ? `cursor at ${studsText(hover.x)}, ${studsText(hover.z)} studs · ${cmText(hover.x)}, ${cmText(hover.z)} cm`
    : "in studs and cm";
  if (snapshot.rulers === 0) return cursor;
  return `${snapshot.rulers} ${snapshot.rulers === 1 ? "ruler" : "rulers"}, ${cursor}`;
}

const NOTE_TOOL_STARTING: HintView = {
  tone: "place",
  title: "Notes",
  detail: null,
  hints: [],
};

const NOTE_TOOL_TITLES: Readonly<Record<NoteToolKind, string>> = {
  zone: "Drawing zones",
  text: "Placing labels",
  ruler: "Drawing rulers",
  legend: "Placing a legend",
};

const NOTE_TOOL_COMMANDS: Readonly<Record<NoteToolKind, CommandId>> = {
  zone: "zone-tool",
  text: "label-tool",
  ruler: "ruler-tool",
  legend: "legend-tool",
};

function noteHints(noteTool: NoteToolView): ToolHint[] {
  const done = key(NOTE_TOOL_COMMANDS[noteTool.tool], "done");
  switch (noteTool.tool) {
    case "zone":
      if (noteTool.draft === "polygon") {
        return [
          gesture("Click", "add a corner"),
          key("close-zone", "close"),
          key("delete", "remove corner"),
          key("cancel", "cancel"),
        ];
      }
      return [
        gesture("Drag", "draw a rectangle"),
        gesture("Click", "polygon or select"),
        gesture("Drag a zone", "move or reshape"),
        key("delete", "delete"),
        key("cancel", "deselect"),
        done,
      ];
    case "text":
      return [
        gesture("Click", "place or select"),
        gesture("Drag a label", "move it"),
        key("rotate", "turn"),
        key("delete", "delete"),
        key("cancel", "deselect"),
        done,
      ];
    case "legend":
      return [
        gesture("Click", "place or select"),
        gesture("Drag a legend", "move it"),
        key("delete", "delete"),
        key("cancel", "deselect"),
        done,
      ];
    case "ruler":
      return [
        gesture("Drag", "lay a ruler"),
        gesture("Click", "select a ruler"),
        gesture("Drag an end", "move it"),
        key("delete", "delete"),
        key("cancel", "deselect"),
        done,
      ];
    default: {
      const unhandled: never = noteTool.tool;
      throw new Error(`unhandled note tool ${String(unhandled)}`);
    }
  }
}

function noteView(noteTool: NoteToolView): HintView {
  return {
    tone: noteTool.refusal === null ? "place" : "warn",
    title: NOTE_TOOL_TITLES[noteTool.tool],
    detail: noteTool.refusal ?? noteTool.detail,
    hints: noteHints(noteTool),
  };
}

function verdictSpeech(feedback: PlacementFeedback, heading: string): string | null {
  if (feedback.tone === "pending") return null;
  const said = feedback.lines.filter(unturned).map(lineText).join(" · ");
  if (feedback.tone === "waiting") return said || null;
  if (feedback.tone === "refused") return `${heading}. Refused: ${said}`;
  return `${heading}. ${said || "Fits here"}`;
}

function unhoveredSpeech(snapshot: EditorSnapshot, title: string, heading: string): string {
  if (snapshot.ghostSettled) return `Placed ${itemLabel(snapshot.catalog, snapshot.activeItem)}`;
  return `${title}. ${heading}`;
}

function unturned(placementLine: PlacementLine): boolean {
  return placementLine.kind !== "turn";
}

function shownInDetail(placementLine: PlacementLine): boolean {
  return !showsLate(placementLine) && placementLine.kind !== "stage";
}

function clickText(tone: PlacementTone | undefined): string {
  if (tone === "refused") return "refused here";
  return tone === "waiting" ? "place when ready" : "place";
}

function placeHints(snapshot: EditorSnapshot, feedback: PlacementFeedback | null): ToolHint[] {
  const click = gesture("Click", clickText(feedback?.tone));
  const kept = MODE_NAMES[snapshot.placementMode].toLowerCase();
  if (snapshot.placementModeOverride) return [click, holdAlt(`${kept} again`, true)];
  const turning =
    (snapshot.hover?.turnOnR ?? false) &&
    (feedback?.lines.some((placementLine) => !unturned(placementLine)) ?? false);
  const rotate = key("rotate", turning ? "turn to snap" : "rotate");
  if (snapshot.keyboardCursor !== null) {
    return [
      key("cursor-commit", feedback?.tone === "refused" ? "refused here" : "place here"),
      key("cursor-forward", "move"),
      rotate,
      key("cancel", "hide the cursor"),
    ];
  }
  const other = MODE_NAMES[otherPlacementMode(snapshot.placementMode)].toLowerCase();
  return [
    click,
    rotate,
    key("toggle-placement-mode", other),
    gesture("Drag", "fill an area"),
    key("cycle-fill-grid", fillGridText(snapshot.fillGridStuds)),
    holdAlt(`${other} while held`, false),
    key("open-palette", "another part"),
    key("select-tool", "done"),
  ];
}

function filledSpeech(filled: Omit<HintView, "hints">): ToolSpeech {
  return { verdict: [filled.title, filled.detail].filter(Boolean).join(". "), turn: null };
}

function cursorText(snapshot: EditorSnapshot): string | null {
  const cell = snapshot.keyboardCursor;
  if (cell === null) return null;
  return `cursor at ${cell.x / STUD_LDU + 0}, ${cell.z / STUD_LDU + 0} studs`;
}

function selectDetail(snapshot: EditorSnapshot): string | null {
  const parts = [selectionFilterText(snapshot.selectionFilter), cursorText(snapshot)].filter(
    (part) => part !== null,
  );
  return parts.length === 0 ? null : parts.join(" · ");
}

function selectionSpot(selection: SelectionView | null): { readonly spot?: string } {
  const at = selection?.pivotStuds;
  return at ? { spot: `at ${at.x}, ${at.z} studs` } : {};
}

function cursorSentence(snapshot: EditorSnapshot): string | null {
  const cursor = cursorText(snapshot);
  return cursor === null ? null : `${cursor.charAt(0).toUpperCase()}${cursor.slice(1)}`;
}

function withCursor(snapshot: EditorSnapshot, verdict: string | null): string | null {
  const cursor = cursorSentence(snapshot);
  return verdict === null || cursor === null ? verdict : `${cursor}. ${verdict}`;
}

function spokenAtCursor(snapshot: EditorSnapshot, shown: HintView): HintView {
  const cursor = cursorSentence(snapshot);
  if (cursor === null) return shown;
  const title = [shown.title, shown.spot].filter(Boolean).join(", ");
  const smart = snapshot.track ? smartHint(snapshot.track.smart).text : null;
  const turn = [title, shown.detail, smart].filter(Boolean).join(". ");
  return { ...shown, speech: { verdict: cursor, turn } };
}

function pasteSpeech(
  snapshot: EditorSnapshot,
  { aim, placement, refusal }: Extract<GestureView, { readonly dx: number }>,
  title: string,
  found: string | null,
): Partial<PlaceSpeechView> {
  const feedback = placementFeedback(snapshot);
  const cursor = snapshot.keyboardCursor;
  if (cursor === null) return {};
  if (feedback === null) return { busy: true, speech: { verdict: null, turn: title } };
  const judged = aim !== undefined && aim.x === cursor.x && aim.z === cursor.z;
  const heading = `${MODE_NAMES[feedback.mode]}, ${(aim?.rot ?? 0) * DEGREES_PER_QUARTER_TURN}°`;
  const busy = !judged || feedback.tone === "pending" || feedback.tone === "waiting";
  const verdict =
    placement === null && found !== null
      ? `${heading}. ${refusal === null ? "" : "Refused: "}${found}`
      : verdictSpeech(feedback, heading);
  const turn = feedback.lines.find((placementLine) => !unturned(placementLine));
  return {
    busy,
    speech: {
      verdict: withCursor(snapshot, busy ? null : verdict),
      turn: turn ? `${title}. ${lineText(turn)}` : title,
    },
  };
}

function placeView(snapshot: EditorSnapshot, name: string): HintView {
  const feedback = placementFeedback(snapshot);
  const hints = placeHints(snapshot, feedback);
  const { lastFill } = snapshot;
  if (feedback === null && lastFill?.item === snapshot.activeItem) {
    const filled = filledView(lastFill, name);
    return { ...filled, hints, speech: filledSpeech(filled) };
  }
  const pending = feedback?.tone === "pending";
  const mode =
    feedback?.mode ??
    effectivePlacementMode(snapshot.placementMode, snapshot.placementModeOverride);
  const shownRot = snapshot.hover?.placement?.pose.rot ?? snapshot.ghostRot;
  const degrees = `${shownRot * DEGREES_PER_QUARTER_TURN}°`;
  const title = `Placing ${name}`;
  const lines = feedback?.lines ?? [];
  const byPointer = snapshot.keyboardCursor === null;
  const said = byPointer ? [] : lines.filter(shownInDetail).map(lineText);
  const turn = lines.find((placementLine) => !unturned(placementLine));
  const tone = hintTone(feedback?.tone, "place");
  return {
    tone,
    title,
    detail: [MODE_NAMES[mode], degrees, ...said].join(" · "),
    hints,
    busy: pending,
    waiting: byPointer ? null : (lines.find(showsLate)?.text ?? null),
    speech: {
      verdict: withCursor(
        snapshot,
        feedback
          ? verdictSpeech(feedback, `${MODE_NAMES[mode]}, ${degrees}`)
          : unhoveredSpeech(snapshot, title, `${MODE_NAMES[mode]}, ${degrees}`),
      ),
      turn: turn ? lineText(turn) : null,
    },
  };
}

function stillWaitingFor(snapshot: EditorSnapshot): string | null {
  const notice = snapshot.startNotice;
  switch (notice) {
    case "waiting":
      return "Still waiting for the part library…";
    case "engine-waiting":
      return "Still waiting for the layout engine…";
    case "unreachable":
    case "engine":
    case "graphics":
    case null:
      return null;
    default: {
      const unhandled: never = notice;
      throw new Error(`unhandled start notice ${String(unhandled)}`);
    }
  }
}

function view(snapshot: EditorSnapshot, shellMode: ShellMode, viewMode: ViewMode): HintView {
  if (snapshot.status === "loading") {
    return { tone: "idle", title: "Loading…", detail: stillWaitingFor(snapshot), hints: [] };
  }
  if (snapshot.status === "error" && snapshot.startNotice === "unreachable") {
    return {
      tone: "warn",
      title: "Can't reach the part library. Check your connection.",
      detail: null,
      hints: [],
    };
  }
  if (snapshot.status === "error" && snapshot.startNotice === "engine") {
    return {
      tone: "warn",
      title: "The layout engine didn't load. Reload the page to try again.",
      detail: null,
      hints: [],
    };
  }
  if (snapshot.status === "error" && snapshot.startNotice === "graphics") {
    return {
      tone: "warn",
      title:
        "This browser can't show 3D graphics. Turn on hardware acceleration in its settings, or use another browser.",
      detail: null,
      hints: [],
    };
  }
  if (snapshot.status === "error") {
    return {
      tone: "warn",
      title: "The editor couldn't start. Check your connection, then reload the page.",
      detail: null,
      hints: [],
    };
  }
  if (snapshot.status === "stopped") {
    return { tone: "warn", title: STOPPED_TITLE, detail: snapshot.error, hints: [] };
  }
  if (snapshot.opening !== null) {
    const { imported, models } = snapshot.opening;
    return {
      tone: "idle",
      title: `Opening ${snapshot.world?.name ?? "the world"}${models === 0 ? "" : `: ${imported} of ${counted(models, "model", "models")} in`}`,
      detail: OPENING_DETAIL,
      hints: [],
    };
  }
  const cue = snapshot.pickCue;
  if (cue !== null) return pickCueView(cue);
  switch (snapshot.mode) {
    case "place": {
      const held = heldItem(snapshot);
      if (held?.tables === "loading") return loadingView(snapshot, held);
      const name =
        snapshot.heldOfferedLabel !== null &&
        !snapshot.catalog.some((item) => item.id === snapshot.activeItem)
          ? snapshot.heldOfferedLabel.replaceAll("_", " ")
          : itemLabel(snapshot.catalog, snapshot.activeItem);
      if (snapshot.fillDraft) {
        return {
          ...fillingView(snapshot.fillDraft, name),
          hints: [
            key("cycle-fill-grid", fillGridText(snapshot.fillGridStuds)),
            key("rotate", "rotate"),
            key("cancel", "cancel"),
          ],
        };
      }
      const hover = snapshot.hover;
      if (hover?.onRails) {
        return {
          tone: hover.refusal === null ? "place" : "warn",
          title: `Setting ${name} on the rails`,
          detail: hover.refusal ?? railDetail(hover.couples),
          hints: [
            gesture("Click", "set it there"),
            key("rotate", "turn round"),
            key("open-palette", "another part"),
            key("select-tool", "done"),
          ],
        };
      }
      return placeView(snapshot, name);
    }
    case "track": {
      const track = snapshot.track;
      const drag = track?.drag ?? null;
      if (drag && track) {
        const dragged = dragView(drag, track);
        const lays = drag.closure === "exact" || drag.closure === null;
        return {
          ...(lays ? withPreview(dragged, track) : dragged),
          hints:
            drag.fromOpenEnd && track.height.drawingPlates > 0
              ? [key("down-to-table", "down to the table"), key("cancel", "cancel stroke")]
              : [key("cancel", "cancel stroke")],
        };
      }
      const cancelHint = commandEnabled("cancel", snapshot)
        ? key(
            "cancel",
            snapshot.keyboardCursor !== null && snapshot.selection === null
              ? "hide the cursor"
              : "cancel",
          )
        : null;
      const holding = track ? heldPieceView(track, snapshot) : null;
      const released = track ? releaseView(track) : null;
      const active =
        holding ??
        (track?.extend
          ? spokenAtCursor(snapshot, extendView(track.extend, released, track, track.smart))
          : null);
      if (active) {
        return cancelHint
          ? { ...active, hints: [...active.hints.slice(0, -1), cancelHint] }
          : active;
      }
      const closable = (track?.loops.closures.length ?? 0) > 0;
      const endsOpen = (track?.openEnds ?? 0) > 0;
      const hints = [
        gesture("Drag", "lay track"),
        ...(endsOpen ? [key("next-connector", "pick an open end")] : []),
        ...(closable ? [key("close-track-loop", "close gap")] : []),
        ...(track ? [smartHint(track.smart)] : []),
        key("undo", "undo"),
        cancelHint ?? key("select-tool", "done"),
      ];
      if (released) return spokenAtCursor(snapshot, { ...released, hints });
      return spokenAtCursor(snapshot, {
        tone: "track",
        title: "Drawing track",
        detail: endsOpen ? "Click an open end, or press Q or W, to extend it" : null,
        hints,
      });
    }
    case "measure":
      return {
        tone: "select",
        title: "Measuring",
        detail: measureDetail(snapshot),
        hints: [
          gesture("Drag", "lay a ruler"),
          key("delete", "remove the last"),
          key("measure", "done"),
        ],
      };
    case "table": {
      const armed = snapshot.armedTable;
      if (armed) {
        return {
          tone: "place",
          title: `Placing ${armed.name}`,
          detail: `${armed.widthMm} × ${armed.depthMm} mm`,
          hints: [
            gesture("Click", "place one"),
            key("rotate", "turn 90°"),
            key("cancel", "put it down"),
            key("draw-tables", "done"),
          ],
        };
      }
      if (snapshot.drawingAisles) {
        return {
          tone: "place",
          title: "Drawing aisles",
          detail: null,
          hints: [
            gesture("Drag", tablePressText(snapshot.tablePress)),
            key("undo", "undo"),
            key("cancel", "done"),
          ],
        };
      }
      return {
        tone: "place",
        title: "Drawing tables",
        detail: tableStopText(snapshot.tableStoppedAt),
        hints: [
          gesture("Drag", tablePressTarget(snapshot.tablePress, snapshot.pressedTable)),
          key("rotate", "turn table"),
          key("delete", "remove table"),
          key("undo", "undo"),
          key("draw-tables", "done"),
        ],
      };
    }
    case "zone":
    case "text":
    case "ruler":
    case "legend":
      return snapshot.noteTool ? noteView(snapshot.noteTool) : NOTE_TOOL_STARTING;
    case "select": {
      const { selection } = snapshot;
      if (snapshot.gesture) return gestureView(snapshot.gesture, snapshot);
      const primary = selection?.primary;
      if (primary?.kind === "child") {
        return {
          tone: snapshot.selectionRefusal === null ? "select" : "warn",
          title: primary.label,
          detail: snapshot.selectionRefusal ?? `in ${primary.of}${selectionJoinsText(snapshot)}`,
          hints: [
            gesture("Click it again", `select all of ${primary.of}`),
            gesture("Drag", `move all of ${primary.of}`),
            key("rotate", "turn it all"),
            key("delete", "delete this piece"),
            key("focus", "frame"),
            key("select-tool", "deselect"),
          ],
        };
      }
      const single = selection?.members.length === 1;
      if (primary?.kind === "train" && single) {
        return {
          tone: snapshot.selectionRefusal === null ? "select" : "warn",
          title: primary.label,
          detail: snapshot.selectionRefusal ?? snapshot.selectionNote ?? "on the rails",
          hints: [
            gesture("Drag", "move"),
            gesture("Click a vehicle", "pick it"),
            key("rotate", "turn round"),
            key("delete", "delete"),
            key("duplicate", "place more"),
            key("focus", "frame"),
            key("select-tool", "deselect"),
          ],
        };
      }
      if (primary?.kind === "vehicle") {
        return {
          tone: snapshot.selectionRefusal === null ? "select" : "warn",
          title: primary.label,
          detail:
            snapshot.selectionRefusal ??
            `${primary.position} of ${primary.count} in ${primary.train}`,
          hints: [
            key("rotate", "turn round"),
            key("delete", "take out"),
            key("focus", "frame"),
            key("select-tool", "deselect"),
          ],
        };
      }
      if (selection && selection.members.length > 1) {
        return {
          tone: snapshot.selectionRefusal === null ? "select" : "warn",
          title: `${tallyText(selection.tally)} selected`,
          detail:
            snapshot.selectionRefusal ?? snapshot.selectionNote ?? selectionJoinsNote(snapshot),
          hints: [
            gesture("Drag one", "move them all"),
            gesture("Shift-click", "add or take out"),
            key("nudge-forward", "nudge"),
            key("rotate", "rotate"),
            key("copy", "copy"),
            ...(oneItem(selection) ? [key("duplicate", "place more")] : []),
            key("delete", "delete"),
            key("focus", "frame"),
            key("select-tool", "deselect"),
          ],
        };
      }
      if (primary) {
        return {
          tone: snapshot.selectionRefusal === null ? "select" : "warn",
          title: primary.label,
          detail:
            snapshot.selectionRefusal ??
            snapshot.selectionNote ??
            `${primary.kind === "model" ? `${primary.rot * DEGREES_PER_QUARTER_TURN}°` : "laid track"}${selectionJoinsText(snapshot)}`,
          ...selectionSpot(selection),
          hints: [
            gesture("Drag", "move"),
            ...(primary.kind === "model" && primary.assembly && selection.groups.length === 0
              ? [gesture("Click it again", "pick one piece")]
              : []),
            gesture("Shift-click", "add more"),
            key("nudge-forward", "nudge"),
            key("rotate", "rotate"),
            key("delete", "delete"),
            key("copy", "copy"),
            key("duplicate", "place more"),
            key("focus", "frame"),
            key("select-tool", "deselect"),
          ],
        };
      }
      if (shellMode === "play") return playIdleView(snapshot);
      return {
        tone: snapshot.selectionRefusal === null ? "idle" : "warn",
        title: "Select",
        detail: snapshot.selectionRefusal ?? selectDetail(snapshot),
        hints:
          snapshot.keyboardCursor === null
            ? [
                gesture("Click", "select"),
                gesture("Drag", "box-select"),
                gesture("Right-drag", viewMode === "plan" ? "pan" : "orbit"),
                key("paste", "paste"),
                key("open-palette", "find a part"),
                key("draw-track", "draw track"),
                key("show-shortcuts", "all shortcuts"),
              ]
            : [
                key("cursor-commit", "select here"),
                key("cursor-forward", "move the cursor"),
                key("select-next", "next"),
                key("cancel", "hide the cursor"),
              ],
      };
    }
    default: {
      const unhandled: never = snapshot.mode;
      throw new Error(`unhandled mode ${String(unhandled)}`);
    }
  }
}

function playIdleView(snapshot: EditorSnapshot): HintView {
  return {
    tone: snapshot.selectionRefusal === null ? "play" : "warn",
    title: "Play",
    detail: snapshot.selectionRefusal,
    hints: [],
  };
}

function playView(play: PlaySnapshot): HintView {
  const derailed = play.derailSpeedLduPerS > 0;
  return {
    tone: derailed ? "warn" : "play",
    title: derailed ? "Derailed" : "Playing",
    detail: derailed ? "ran off an open end" : null,
    hints: [
      key("throttle-up", "faster"),
      key("throttle-down", "slower, then back"),
      key("stop-train", derailed || underWay(play) ? "stop" : "start"),
      key("rerail", "rerail"),
      gesture("Click a switch", "throw it"),
      key("play", "leave play"),
    ],
  };
}

export function toolHints(
  snapshot: EditorSnapshot,
  play?: PlaySnapshot,
  shellMode: ShellMode = "build",
  viewMode: ViewMode = "orbit",
): ToolHintView {
  const hinted =
    play?.status === "running" && snapshot.status === "ready"
      ? playView(play)
      : view(snapshot, shellMode, viewMode);
  return {
    ...UNSPOKEN,
    ...hinted,
    hints: hinted.hints.filter(
      (hint) => hint.kind !== "key" || commandEnabled(hint.command, snapshot, play),
    ),
  };
}
