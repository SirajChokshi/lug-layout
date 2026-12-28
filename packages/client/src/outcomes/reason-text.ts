import { PLAN_TRACK_REASON, PLAN_TRACK_REMEDY, locatedLabel } from "@brr/domain";
import { SIXTEENTHS_PER_LDU } from "@brr/math";
import { isCustomPartId } from "@brr/schema/bundle";
import {
  CORE_REASON,
  CORE_REMEDY,
  SIXTEENTHS_OF_A_TURN,
  type CoreReasonCode,
  type Reason,
  type Remedy,
  type Subject,
} from "@brr/schema/outcome";
import { ROAD_REASON, type RoadReasonCode } from "../edit/road-reasons.ts";
import { TRACK_REASON, TRACK_REMEDY, type TrackReasonCode } from "../edit/track-reasons.ts";
import { RAIL_REASON, RAIL_REMEDY, type RailReasonCode } from "../trains/rail-reasons.ts";
import { STUDIO_REASON, STUDIO_REMEDY, type StudioReasonCode } from "../import/studio-reasons.ts";
import { WORLD_FILE_REASON, type WorldFileReasonCode } from "@brr/schema/world";
import { builderName } from "./builder-name.ts";
import { REASON, REMEDY, SUBJECT, type ReasonCode } from "./outcome-codes.ts";

export type LocationFormatter = (x: number, z: number, subject?: Subject) => string;

export interface ReasonContext {
  readonly held?: string;
  readonly location?: LocationFormatter;
  readonly showPlace?: boolean;
}

type PlanTrackReasonCode = (typeof PLAN_TRACK_REASON)[keyof typeof PLAN_TRACK_REASON];

type PhrasedCode =
  | ReasonCode
  | CoreReasonCode
  | TrackReasonCode
  | RailReasonCode
  | RoadReasonCode
  | StudioReasonCode
  | WorldFileReasonCode
  | PlanTrackReasonCode;
type Phrase = string | ((reason: Reason, context: ReasonContext) => string);

const SOMETHING = "something";
const NO_REMEDY_TEXTS: ReadonlyArray<string> = [];
const REMEDY_JOIN = " or ";
const REMEDY_LEAD = " · ";
const QUARTER_TURN = 4;
const HALF_TURN = 8;
const THREE_QUARTER_TURN = 12;
const FULL_TURN_DEGREES = 360;

function loopPlace(subject: Subject | undefined): string {
  if (subject === undefined) return "on the plan";
  const name = subject.name ?? subject.id;
  return subject.kind === SUBJECT.table ? `on ${name}` : `through ${name}`;
}

function unverifiedText(subjects: ReadonlyArray<Subject>, count: number): string {
  const last = subjects.at(-1);
  const part = last?.kind === SUBJECT.part ? last : undefined;
  const owners = part === undefined ? subjects : subjects.slice(0, -1);
  if (part !== undefined) {
    const held = `${namesOf(owners)} ${owners.length === 1 ? "holds" : "hold"} ${count} × ${part.name ?? part.id}`;
    if (isCustomPartId(part.id)) {
      return `${held}, a custom part whose joins are only as exact as its file draws them`;
    }
    return `${held}, whose connector poses haven't been verified, so ${count === 1 ? "its" : "their"} joins can't be checked`;
  }
  const its = owners.length === 1 ? "its" : "their";
  return `${namesOf(owners)}: ${its} connector poses haven't been verified, so ${its} joins can't be checked`;
}

function turnDegrees(sixteenths: number): string {
  return String(Number(((sixteenths * FULL_TURN_DEGREES) / SIXTEENTHS_OF_A_TURN).toFixed(1)));
}

function notLdrawText(count: number | undefined): string {
  if (count === undefined) return "it isn't an LDraw file";
  return count === 1 ? "one of its lines isn't LDraw" : `${count} of its lines aren't LDraw`;
}

function counted(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function nameOf(subject: Subject | undefined, fallback = SOMETHING): string {
  return subject?.name === undefined ? fallback : builderName(subject.name);
}

function locatedSubject(subject: Subject, location: LocationFormatter | undefined): Subject {
  if (subject.at === undefined || subject.name === undefined) return subject;
  const { at, ...rest } = subject;
  const name = builderName(subject.name);
  return {
    ...rest,
    name:
      location === undefined
        ? name
        : locatedLabel(
            name,
            location(at.x / SIXTEENTHS_PER_LDU, at.z / SIXTEENTHS_PER_LDU, subject),
          ),
  };
}

function locatedReason(reason: Reason, location: LocationFormatter | undefined): Reason {
  const located =
    reason.subjects.some((subject) => subject.at !== undefined) ||
    (reason.remedies?.some((remedy) => remedy.subjects.some((s) => s.at !== undefined)) ?? false);
  if (!located) return reason;
  return {
    ...reason,
    subjects: reason.subjects.map((subject) => locatedSubject(subject, location)),
    ...(reason.remedies === undefined
      ? {}
      : {
          remedies: reason.remedies.map((remedy) => ({
            ...remedy,
            subjects: remedy.subjects.map((subject) => locatedSubject(subject, location)),
          })),
        }),
  };
}

function otherName(subject: Subject | undefined, context: ReasonContext): string {
  const name = nameOf(subject);
  return subject?.name !== undefined && name === context.held ? `another ${name}` : name;
}

export function onHiddenLayer(layer: Subject | undefined): string {
  return layer === undefined ? "" : ` on hidden layer "${layer.name ?? SOMETHING}"`;
}

function whereHidden(subjects: ReadonlyArray<Subject>): string {
  const last = subjects[subjects.length - 1];
  return last?.kind === SUBJECT.hiddenLayer ? onHiddenLayer(last) : "";
}

function hiddenNamed(subjects: ReadonlyArray<Subject>, context: ReasonContext): string {
  const placed = subjects.slice(0, -1);
  const names = placed.length === 1 ? otherName(placed[0], context) : builderNamesOf(placed);
  return `${names}${whereHidden(subjects)}`;
}

function overlapText(subjects: ReadonlyArray<Subject>, context: ReasonContext): string {
  const [model, piece] = subjects;
  const other = `${otherName(model, context)}${whereHidden(subjects)}`;
  if (piece?.name === undefined || piece.kind === SUBJECT.hiddenLayer) return `overlaps ${other}`;
  const name = builderName(piece.name);
  return piece.kind === SUBJECT.held
    ? `its ${name} overlaps ${other}`
    : `overlaps the ${name} of ${other}`;
}

function builderNamesOf(subjects: ReadonlyArray<Subject>): string {
  const names = [...new Set(subjects.map((subject) => nameOf(subject)))];
  if (names.length <= 1) return names[0] ?? SOMETHING;
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? SOMETHING}`;
}

function standingText(subjects: ReadonlyArray<Subject>): string {
  if (subjects.length === 1) return nameOf(subjects[0], "a track piece");
  const pieces = subjects.filter(({ kind }) => kind === SUBJECT.trackPiece).length;
  const models = subjects.length - pieces;
  return [
    ...(models > 0 ? [counted(models, "model", "models")] : []),
    ...(pieces > 0 ? [counted(pieces, "track piece", "track pieces")] : []),
  ].join(" and ");
}

function stayedText(subjects: ReadonlyArray<Subject>): string {
  const layer = subjects.find(({ kind }) => kind === SUBJECT.layer);
  const stayed = subjects.filter(({ kind }) => kind !== SUBJECT.layer);
  const where = stayed.length === 1 ? "where it was" : "where they were";
  const lock =
    layer === undefined
      ? "because of locked layers"
      : `because layer "${layer.name ?? SOMETHING}" is locked`;
  return `${standingText(stayed)} stayed ${where}, ${lock}`;
}

const LISTED_NAMES = 3;

type NameCount = readonly [name: string, count: number];

function countsOf(names: ReadonlyArray<string>): ReadonlyArray<NameCount> {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return [...counts];
}

function timesText([name, count]: NameCount): string {
  return count === 1 ? name : `${name} ×${count}`;
}

function namesOf(subjects: ReadonlyArray<Subject>): string {
  const listed = countsOf(subjects.map((subject) => subject.name ?? subject.id)).slice(
    0,
    LISTED_NAMES,
  );
  const shown = listed.map(timesText);
  const more = listed.reduce((left, [, count]) => left - count, subjects.length);
  if (more > 0) return `${shown.join(", ")} and ${more.toLocaleString("en")} more`;
  if (shown.length <= 1) return shown[0] ?? "";
  return `${shown.slice(0, -1).join(", ")} and ${shown.at(-1) ?? ""}`;
}

function partsInColours(subjects: ReadonlyArray<Subject>): ReadonlyArray<string> {
  const listed: string[] = [];
  for (let at = 0; at < subjects.length; at++) {
    const subject = subjects[at];
    const colour = subjects[at + 1];
    if (!subject) continue;
    const part = subject.name ?? subject.id;
    if (subject.kind === SUBJECT.part && colour?.kind === SUBJECT.colour) {
      listed.push(`${part} in ${colour.name ?? colour.id}`);
      at++;
    } else {
      listed.push(part);
    }
  }
  return listed;
}

function byCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function tallied(entries: ReadonlyArray<string>): string {
  return countsOf(entries.toSorted(byCodePoint)).map(timesText).join(", ");
}

function unloadedSentence(
  entries: ReadonlyArray<string>,
  one: string,
  many: string,
): string | null {
  if (entries.length === 0) return null;
  const kept = entries.length === 1 ? "It's kept" : "They're kept";
  return `${counted(entries.length, one, many)} couldn't be loaded: ${tallied(entries)}. ${kept} in the world file but not drawn or counted.`;
}

function namesOfKind(subjects: ReadonlyArray<Subject>, kind: string): ReadonlyArray<string> {
  return subjects
    .filter((subject) => subject.kind === kind)
    .map((subject) => subject.name ?? subject.id);
}

function unloadedText({ subjects }: Reason): string {
  const placed = subjects.filter(
    (subject) => subject.kind === SUBJECT.part || subject.kind === SUBJECT.colour,
  );
  const sentences = [
    unloadedSentence(partsInColours(placed), "placement", "placements"),
    unloadedSentence(namesOfKind(subjects, SUBJECT.trackPiece), "track piece", "track pieces"),
    unloadedSentence(namesOfKind(subjects, SUBJECT.train), "train", "trains"),
  ].filter((sentence) => sentence !== null);
  return sentences.length === 0
    ? "some placements couldn't be loaded; they're kept in the world file"
    : sentences.join(" ");
}

function movedText(subjects: ReadonlyArray<Subject>): string {
  const moves: string[] = [];
  for (let at = 0; at < subjects.length; at++) {
    const older = subjects[at];
    const part = subjects[at + 1];
    if (older?.kind !== SUBJECT.oldPart || part?.kind !== SUBJECT.part) continue;
    moves.push(`${older.name ?? older.id} is now ${part.name ?? part.id}`);
    at++;
  }
  return moves.length === 0
    ? "some of its parts have moved in the LDraw library"
    : `Updated from older part numbers (${moves.join(", ")}).`;
}

function isAre(subjects: ReadonlyArray<Subject>): string {
  return subjects.length === 1 ? "is" : "are";
}

function fileName({ subjects }: Reason): string {
  return subjects[0]?.name ?? "the file";
}

function itOrNames(subjects: ReadonlyArray<Subject>): string {
  return subjects.length === 0 ? "it" : namesOf(subjects);
}

function selectSetting(kinds: string | undefined, layer: Subject | undefined): string {
  if (layer === undefined) return kinds ?? SOMETHING;
  const onLayer = `layer "${layer.name ?? SOMETHING}"`;
  return kinds === undefined ? onLayer : `${kinds} on ${onLayer}`;
}

const PHRASES: Readonly<Record<PhrasedCode, Phrase>> = {
  [REASON.explained]: ({ detail }) => detail ?? "it was refused",
  [REASON.failed]: ({ detail }) => detail ?? "it failed",
  [REASON.partNotInLibrary]: ({ subjects }) =>
    `${namesOf(subjects)} ${isAre(subjects)} not in the LDraw library`,
  [REASON.partSubfileMissing]: ({ subjects, detail }) =>
    `${namesOf(subjects)} needs ${detail ?? "a sub-file"}, which isn't in the LDraw library`,
  [REASON.partUnofficial]: ({ subjects }) =>
    `${namesOf(subjects)} ${subjects.length === 1 ? "is an unofficial LDraw part that isn't" : "are unofficial LDraw parts that aren't"} on the allowlist`,
  [REASON.partRefused]: ({ subjects, detail }) =>
    `${namesOf(subjects)} wasn't drawn: ${detail ?? "it couldn't be read"}`,
  [REASON.unknownColour]: ({ subjects }) =>
    `${namesOf(subjects)} ${subjects.length === 1 ? "isn't an LDraw colour" : "aren't LDraw colours"}`,
  [REASON.partsUnloaded]: unloadedText,
  [REASON.looseGeometry]: ({ subjects }) =>
    `${namesOf(subjects)} draws shapes outside any part, which aren't drawn`,
  [REASON.nothingSnaps]: ({ subjects }) =>
    `nothing can snap to ${namesOf(subjects)}, because no studs, holes or clips were found in ${subjects.length === 1 ? "its shape" : "their shapes"}`,
  [REASON.connectorsUnread]: ({ subjects }) =>
    `the part library didn't send what ${namesOf(subjects)} ${subjects.length === 1 ? "needs" : "need"} to snap to other parts`,
  [REASON.connectorsUnreadHere]: ({ subjects }) =>
    `nothing can snap to ${namesOf(subjects)} yet, because the part library didn't answer when this world opened: reload the page to try again`,
  [REASON.alreadyImported]: ({ subjects }) =>
    `${namesOf(subjects)} ${isAre(subjects)} already in Your models, so ${subjects.length === 1 ? "it isn't" : "they aren't"} added again`,
  [REASON.leftStanding]: ({ subjects }) =>
    `${standingText(subjects)} ${subjects.length === 1 ? "was" : "were"} left standing there`,
  [REASON.stayedLocked]: ({ subjects }) => stayedText(subjects),
  [REASON.leftOffTables]: ({ subjects }) =>
    subjects.length === 1
      ? `${namesOf(subjects)} no longer stands on a table`
      : `${counted(subjects.length, "model", "models")} no longer stand on a table: ${namesOf(subjects)}`,
  [REASON.dragToLay]:
    "drag across the table to lay track, or click an open end's arrow to extend it",
  [REASON.alreadyThereMove]: "the selection is already there",
  [REASON.outsideWorld]: "that's outside the world's range",
  [REASON.numberedName]: (reason) =>
    `${fileName(reason)} is listed as ${reason.detail ?? fileName(reason)}, because Your models already has a different ${fileName(reason)}`,
  [REASON.planFileLeavesOut]: ({ detail }) =>
    `a plan file holds the plan's models, track, print sheets and event, so ${detail ?? "it leaves the rest out"}; export the world (.brr.zip) to keep everything`,
  [REASON.planFileMissingPieces]: ({ detail }) =>
    `the plan file records missing pieces: ${detail ?? "pieces that couldn't be placed"}`,
  [REASON.planFileOverlaps]: ({ detail }) => detail ?? "it overlaps what's in this world",
  [REASON.planOverPlan]: ({ subjects }) => {
    const plans = subjects.map((plan) => ({ ...plan, name: `"${plan.name ?? plan.id}"` }));
    return `it lies over ${namesOf(plans)}, so what stands where they overlap is counted and checked in ${subjects.length === 1 ? "both" : "each of these"} plans`;
  },
  [REASON.kitLeavesOut]: ({ detail }) =>
    `a kit carries parts and track only, so ${detail ?? "it leaves the rest out"}`,
  [REASON.kitNumbered]: ({ detail }) => detail ?? "there's already a different kit of that name",
  [REASON.storageUnavailable]:
    "this browser isn't letting the app store worlds; File > Export the world keeps this one",
  [REASON.storageFull]:
    "this browser's storage for the site is full, even after freeing its cached part files; the edits stay in this tab and saving is tried again with the next change, and File > Export the world keeps them now",
  [REASON.savesItself]:
    "every change is saved in this browser as you go; File > Export the world (.brr.zip) makes a file to keep or share",
  [REASON.versionsStay]: ({ count }) =>
    count === undefined
      ? "any named versions it has stay in this browser"
      : `its ${count === 1 ? "named version stays" : `${count} named versions stay`} in this browser`,
  [REASON.editorLoading]: "the editor is still loading",
  [REASON.editorStopped]: "the editor isn't running; reload the page",
  [REASON.readOnly]: "another tab is editing this world; edit here to move editing to this tab",
  [REASON.partUnread]:
    "part of this world can't be read back in this browser, so it's read-only; open a saved version (File > Versions), or export it and open that file",
  [REASON.otherTabKeptEditing]:
    "the other tab couldn't save its edits, so it kept editing; try again once it has saved",
  [REASON.savedElsewhere]:
    "another tab saved a newer copy of this world, so this tab no longer saves it",
  [REASON.stillOpening]:
    "this world is still opening, so editing starts once every placed model is in",
  [REASON.playing]: "leave Play first (Shift+P)",
  [REASON.showcasing]: "leave the showcase view first (Esc)",
  [REASON.notPlaying]: "Play isn't running: press Shift+P to start it",
  [REASON.derailed]: "the train is off the rails: press E to put it back",
  [REASON.notDerailed]: "every train is on the rails",
  [REASON.noTrack]: "no track is laid",
  [REASON.noTrain]:
    "no train is on the rails: hold a train over the track and click to set it down",
  [REASON.topSpeed]: "the train is already at top speed that way",
  [REASON.nothingSelected]: "nothing is selected",
  [REASON.mixedSelection]: "the selection mixes different items: copy and paste instead",
  [REASON.selectTwo]: "select two or more items to group them",
  [REASON.noGroupSelected]: "no group is selected",
  [REASON.noSwitchSelected]: "no switch is selected",
  [REASON.severalSwitches]: "select one switch to swap its hand",
  [REASON.notMovable]: "trains on the rails can't be moved, copied or grouped this way yet",
  [REASON.dragging]: "finish the drag first",
  [REASON.notSelecting]: "it works in Select: press Esc first",
  [REASON.nothingToRotate]: "hold a part or select a model to turn it",
  [REASON.nothingHeld]: "nothing is held: pick a part from the library first",
  [REASON.noHeldSwitch]: "no switch is held or selected",
  [REASON.noHeldTrack]: "no track piece is held",
  [REASON.noOpenEnd]: "no open track end is picked: press T and point at an end",
  [REASON.noTrackToExtend]:
    "there's no open track end: drag across the table to lay track, or pick a track piece from the library",
  [REASON.noTrackChoice]:
    "there's nothing to choose between: pick an open end or hold a piece that comes in sizes",
  [REASON.notDrawingTrack]: "it works while drawing track: press T first",
  [REASON.noGap]: "there's no gap that track pieces can close",
  [REASON.atTableHeight]: "the track is already at table height",
  [REASON.heightWhileDrawing]:
    "PageUp and PageDown set the height of track you're drawing (press T); placed track and models keep their height for now",
  [REASON.emptyClipboard]:
    "nothing is copied yet: select something and use Copy the selection first",
  [REASON.nothingToUndo]: "there's nothing to undo",
  [REASON.nothingToRedo]: "there's nothing to redo",
  [REASON.nothingToCancel]: "there's nothing to cancel",
  [REASON.noTrackSystem]: "no track system is loaded",
  [REASON.noHover]: "point at the table first",
  [REASON.noRulers]: "there are no rulers to delete",
  [REASON.noTableHovered]: "point at a table first",
  [REASON.noNoteSelected]: "select a note first",
  [REASON.noZoneDraft]: "no zone is being drawn",
  [REASON.holdingPiece]: "put the held piece down first: press Esc",
  [REASON.alreadyThere]: "the same part is already there",
  [REASON.importRefused]: ({ detail }) => detail ?? "it can't be imported",
  [REASON.partMeshUnloaded]: ({ subjects }) =>
    `the part bundle didn't send the mesh of ${namesOf(subjects)}. Try again`,
  [REASON.notAModelFile]: ({ subjects }) =>
    `${itOrNames(subjects)} isn't a model file: import LDraw (.ldr, .mpd, .dat) or Studio (.io) files`,
  [REASON.worldFile]: ({ subjects }) =>
    `${subjects.length === 0 ? "it's" : `${namesOf(subjects)} is`} a world file: open it with File > Import a world (.brr.zip)…`,
  [REASON.planFile]: ({ subjects }) =>
    `${subjects.length === 0 ? "it's" : `${namesOf(subjects)} is`} a plan file: open it with File > Open a plan file (.brrplan.zip)… or add it with File > Add a world or plan file to this world…`,
  [REASON.zipFile]: ({ subjects }) =>
    `${subjects.length === 0 ? "it's" : `${namesOf(subjects)} is`} a zip: unzip it and add the model files inside, or open it with File > Import a world (.brr.zip)… if Brick Railroad saved it`,
  [REASON.mapFile]: ({ subjects }) =>
    `${subjects.length === 0 ? "it's" : `${namesOf(subjects)} is`} a BlueBrick map: open it with File > Import a BlueBrick map…`,
  [REASON.besideMap]: ({ subjects }) =>
    `${namesOf(subjects)} ${subjects.length === 1 ? "was" : "were"} left out, because a BlueBrick map opens on its own: drop ${subjects.length === 1 ? "it" : "them"} again separately`,
  [REASON.importRunning]: "an import is still running",
  [REASON.importCancelled]: ({ subjects }) =>
    subjects.length === 0
      ? "you cancelled the import"
      : `${namesOf(subjects)}: you cancelled ${subjects.length === 1 ? "its" : "their"} import`,
  [REASON.studioLineNotRead]: ({ subjects }) =>
    `${namesOf(subjects)} of the Studio file ${subjects.length === 1 ? "is a part line" : "are part lines"} without the fields a part line needs, so ${subjects.length === 1 ? "that part isn't" : "those parts aren't"} in the model`,
  [REASON.damagedLine]: ({ subjects }) =>
    `${namesOf(subjects)} of the file ${subjects.length === 1 ? "is a damaged part or shape line" : "are damaged part or shape lines"}, so ${subjects.length === 1 ? "what it draws isn't" : "what they draw isn't"} in the model`,
  [REASON.heldOfImported]: ({ subjects }) => {
    const others = subjects.slice(1);
    return `${namesOf(subjects.slice(0, 1))} is held; ${namesOf(others)} ${isAre(others)} in Your models`;
  },
  [REASON.layerLocked]: ({ subjects, detail }) =>
    detail ?? `layer "${subjects[0]?.name ?? SOMETHING}" is locked, so nothing can be added to it`,
  [REASON.layerHidden]: ({ subjects }) =>
    `layer "${subjects[0]?.name ?? SOMETHING}" is hidden, so nothing can be added to it`,
  [REASON.outsideSelectFilter]: ({ subjects, detail }) =>
    `Select is set to ${selectSetting(detail, subjects[0])}`,
  [REASON.trackLocked]: ({ subjects }) =>
    `the track there is on locked layer "${subjects[0]?.name ?? SOMETHING}"`,
  [REASON.replaceLocked]: ({ subjects }) =>
    `${builderName(subjects[0]?.name ?? "the plate under it")} is on locked layer "${subjects[1]?.name ?? SOMETHING}", so it can't be replaced`,
  [REASON.replaceStrands]: ({ subjects }) => {
    const [stranded, plate] = subjects;
    const track = stranded?.kind === SUBJECT.trackPiece;
    const under = plate === undefined ? "the plates under it" : `${nameOf(plate)} under it`;
    const piece = track ? `the ${nameOf(stranded)} laid there` : nameOf(stranded);
    const holds = plate === undefined ? "they hold up" : "it holds up";
    const off = plate === undefined ? "them" : "it";
    return `can't replace ${under}: ${holds} ${piece}. To place this, move ${track ? "that track" : "that model"} off ${off} first`;
  },
  [REASON.standsOnHidden]: ({ subjects }, context) =>
    `it stands on ${hiddenNamed(subjects, context)}`,
  [REASON.joinsHidden]: ({ subjects }, context) => `it joins ${hiddenNamed(subjects, context)}`,
  [REASON.belowTable]: "would go below the table",
  [REASON.cannotSeatExactly]: ({ subjects }, context) =>
    `cannot seat exactly with ${otherName(subjects[0], context)}${whereHidden(subjects)}: a connector there is tilted`,
  [REASON.tipsOff]: ({ subjects }) =>
    `would tip off ${nameOf(subjects[0], "what it touches")}${whereHidden(subjects)}, its weight isn't over what it stands on`,
  [CORE_REASON.collides]: ({ subjects }, context) => overlapText(subjects, context),
  [CORE_REASON.noSupport]: ({ detail }) => detail ?? "nothing here to rest on",
  [CORE_REASON.shapesPending]: ({ subjects }) =>
    `waiting for part shapes to check it against ${nameOf(subjects[0])}${whereHidden(subjects)}…`,
  [CORE_REASON.shapeMissing]: ({ subjects }) =>
    `can't check it against ${nameOf(subjects[0])}${whereHidden(subjects)}: the shape of ${nameOf(subjects[1], "a part")} didn't load`,
  [CORE_REASON.connectorsPending]:
    "its connectors are still being read, so it can't be checked here yet",
  [TRACK_REASON.crossesPiece]: ({ subjects }) =>
    `crosses the ${nameOf(subjects[0], "track")} laid there${whereHidden(subjects)}`,
  [TRACK_REASON.crossesRun]: "crosses the run you're drawing",
  [TRACK_REASON.outerLoopWontClose]:
    "no outer loop can close around the loop beside it with this system's own track",
  [TRACK_REASON.outerLoopUnevenSide]:
    "a side of the loop beside it isn't made of whole straights of this system's track",
  [TRACK_REASON.outerLoopOffLattice]:
    "the loop beside it sits off the stud lattice, so no outer loop can sit beside it",
  [TRACK_REASON.outerLoopNoSpacing]:
    "this system's crossovers don't agree on a spacing for an outer loop beside the loop here",
  [TRACK_REASON.noSecondLine]:
    "there's no second line here to cross over to: draw a line beside this one first, or hold a passing siding",
  [TRACK_REASON.runsInto]: ({ subjects }, context) =>
    `runs into ${otherName(subjects[0], context)}${whereHidden(subjects)}`,
  [TRACK_REASON.onStudlessTop]: ({ subjects }) =>
    `would sit on ${nameOf(subjects[0])}${whereHidden(subjects)} where it has no studs`,
  [TRACK_REASON.trainOnPiece]: ({ subjects }) =>
    subjects[1] === undefined
      ? `${nameOf(subjects[0])} stands on this track`
      : `${nameOf(subjects[0])} stands on the ${nameOf(subjects[1], "track")} it would replace`,
  [PLAN_TRACK_REASON.reversingLoop]: ({ subjects, count }) =>
    `reversing loop ${loopPlace(subjects[0])} (${counted(count ?? 0, "piece", "pieces")}): it turns a train round, which shorts two-rail powered track`,
  [PLAN_TRACK_REASON.posesUnverified]: ({ subjects, count }) =>
    unverifiedText(subjects, count ?? 0),
  [TRACK_REASON.fitRight]: ({ subjects, count }) =>
    `the nearest ${nameOf(subjects[0], "part")} sits ${counted(count ?? 0, "stud", "studs")} to the right of this run's line`,
  [TRACK_REASON.fitLeft]: ({ subjects, count }) =>
    `the nearest ${nameOf(subjects[0], "part")} sits ${counted(count ?? 0, "stud", "studs")} to the left of this run's line`,
  [TRACK_REASON.fitNearer]: ({ count }) =>
    `this run starts ${counted(count ?? 0, "stud", "studs")} too far from it to meet it with whole straights`,
  [TRACK_REASON.fitFurther]: ({ count }) =>
    `this run starts ${counted(count ?? 0, "stud", "studs")} too close to it to meet it with whole straights`,
  [TRACK_REASON.endHigher]: ({ subjects, count }) =>
    `the end of the ${nameOf(subjects[0], "track")} there is ${counted(count ?? 0, "plate", "plates")} higher`,
  [TRACK_REASON.endLower]: ({ subjects, count }) =>
    `the end of the ${nameOf(subjects[0], "track")} there is ${counted(count ?? 0, "plate", "plates")} lower`,
  [TRACK_REASON.endTurned]: ({ subjects, count }) =>
    `the end of the ${nameOf(subjects[0], "track")} there is turned ${turnDegrees(count ?? 0)}° to it, and a model turns only a quarter turn at a time`,
  [TRACK_REASON.endShort]: ({ subjects, count }) =>
    `its track stops ${counted(count ?? 0, "stud", "studs")} short of the end of the ${nameOf(subjects[0], "track")} it faces`,
  [TRACK_REASON.endPast]: ({ subjects, count }) =>
    `its track runs ${counted(count ?? 0, "stud", "studs")} past the end of the ${nameOf(subjects[0], "track")} it faces`,
  [TRACK_REASON.endLeft]: ({ subjects, count }) =>
    `the end of the ${nameOf(subjects[0], "track")} there is ${counted(count ?? 0, "stud", "studs")} to its left`,
  [TRACK_REASON.endRight]: ({ subjects, count }) =>
    `the end of the ${nameOf(subjects[0], "track")} there is ${counted(count ?? 0, "stud", "studs")} to its right`,
  [TRACK_REASON.endSkewed]: ({ subjects }) =>
    `the end of the ${nameOf(subjects[0], "track")} there is off this track's line`,
  [TRACK_REASON.strokeAhead]: ({ count }) => `target ${counted(count ?? 0, "stud", "studs")} ahead`,
  [TRACK_REASON.strokeBehind]: ({ count }) =>
    `target ${counted(count ?? 0, "stud", "studs")} behind`,
  [TRACK_REASON.strokeLeft]: ({ count }) =>
    `target ${counted(count ?? 0, "stud", "studs")} to the left`,
  [TRACK_REASON.strokeRight]: ({ count }) =>
    `target ${counted(count ?? 0, "stud", "studs")} to the right`,
  [TRACK_REASON.strokeApart]: () => "target off this run's line",
  [TRACK_REASON.strokeHigher]: ({ count }) =>
    `target ${counted(count ?? 0, "plate", "plates")} higher`,
  [TRACK_REASON.strokeLower]: ({ count }) =>
    `target ${counted(count ?? 0, "plate", "plates")} lower`,
  [TRACK_REASON.strokeTurned]: ({ count }) => `target turned ${turnDegrees(count ?? 0)}°`,
  [TRACK_REASON.strokeQuarter]: ({ count }) =>
    `target meets this run ${count === 2 ? "a half turn" : "a quarter turn"} round`,
  [TRACK_REASON.strokeReach]: () => "this run would join exactly at the ghost's end",
  [TRACK_REASON.strokeStart]: () => "this run would join exactly only where it starts",
  [TRACK_REASON.moduleAhead]: ({ count }) => `${counted(count ?? 0, "stud", "studs")} ahead`,
  [TRACK_REASON.moduleBehind]: ({ count }) => `${counted(count ?? 0, "stud", "studs")} back`,
  [TRACK_REASON.moduleLeft]: ({ count }) => `${counted(count ?? 0, "stud", "studs")} left`,
  [TRACK_REASON.moduleRight]: ({ count }) => `${counted(count ?? 0, "stud", "studs")} right`,
  [TRACK_REASON.moduleHigher]: ({ count }) => `${counted(count ?? 0, "plate", "plates")} up`,
  [TRACK_REASON.moduleLower]: ({ count }) => `${counted(count ?? 0, "plate", "plates")} down`,
  [TRACK_REASON.moduleTurned]: ({ count }) =>
    count === 2 ? "a half turn round" : "a quarter turn round",
  [TRACK_REASON.moduleUnreachable]: () => "no stud-grid offset joins the module there",
  [TRACK_REASON.endQuarter]: ({ subjects, count }) =>
    `the end of the ${nameOf(subjects[0], "track")} there meets it ${count === 2 ? "a half turn" : "a quarter turn"} round`,
  [RAIL_REASON.offRails]: "not on the rails",
  [RAIL_REASON.seatByClick]: "stands on the rails here: a click sets it on them",
  [RAIL_REASON.cutsTrain]: ({ subjects }) => `cuts through ${nameOf(subjects[0])} standing there`,
  [ROAD_REASON.overlap]: ({ count }) => `overlaps ${counted(count ?? 0, "stud", "studs")} of road`,
  [REASON.studioLayout]: "a Studio file imports as one model",
  [REASON.libraryUnanswered]: ({ subjects }) =>
    `the part library didn't answer for ${sectionName(subjects[0])}`,
  [REASON.libraryUnserved]: ({ subjects }) =>
    `the part library didn't serve ${sectionName(subjects[0])}`,
  [REASON.libraryBusy]: ({ subjects }) =>
    `the part library is busy and didn't send ${sectionName(subjects[0])}`,
  [REASON.noPlan]: "this world has no plan yet: draw a table or make a plan first",
  [REASON.planClosed]: ({ subjects }) => {
    const plan = subjects[0]?.name;
    return `${plan === undefined ? "the plan" : `"${plan}"`} is no longer open`;
  },
  [CORE_REASON.emptyFile]: "the file is empty",
  [CORE_REASON.notLdraw]: ({ count }) => notLdrawText(count),
  [CORE_REASON.damagedLines]: ({ count }) =>
    count === 1
      ? "one of its part lines is damaged, so it draws nothing"
      : `${count ?? 0} of its part lines are damaged, so it draws nothing`,
  [CORE_REASON.noParts]: "it has only comments, no parts",
  [CORE_REASON.submodelLoop]: ({ subjects }) => loopText(subjects),
  [CORE_REASON.submodelTooDeep]: ({ subjects, count }) =>
    `its submodels nest more than ${count ?? 0} deep at ${sectionName(subjects[0])}`,
  [CORE_REASON.offGrid]: ({ count }) =>
    `its parts sit between studs, so it can't stand on the table's stud grid${unreadRecords(count)}`,
  [CORE_REASON.bakeFailed]: ({ detail }) => `it couldn't be built: ${detail ?? "the bake failed"}`,
  [CORE_REASON.nothingDrawn]: "nothing in it could be drawn",
  [STUDIO_REASON.empty]: "the file is empty",
  [STUDIO_REASON.incomplete]: "the file is incomplete or damaged",
  [STUDIO_REASON.ldrawText]: "it's an LDraw text file, not a Studio file",
  [STUDIO_REASON.notStudio]: "it isn't a Studio .io file",
  [STUDIO_REASON.damaged]: "the Studio file is damaged",
  [STUDIO_REASON.unsupportedZip]: "it's packed as a kind of ZIP this app can't read",
  [STUDIO_REASON.encrypted]: "it's an encrypted file from an older Studio",
  [STUDIO_REASON.noModel]: "the Studio file has no model in it",
  [STUDIO_REASON.tooLarge]: "the Studio file is too big to read once it's unpacked",
  [WORLD_FILE_REASON.empty]: "the file is empty",
  [WORLD_FILE_REASON.incomplete]: "the file is incomplete: it was cut short",
  [WORLD_FILE_REASON.notSaved]: "it isn't a file Brick Railroad saved",
  [WORLD_FILE_REASON.damaged]: "the file is damaged",
  [WORLD_FILE_REASON.newer]:
    "it was saved by a newer version of Brick Railroad; reload the page to get that version",
  [REASON.unsavedEdits]: ({ subjects, detail }) =>
    `"${subjects[0]?.name ?? SOMETHING}" has edits that weren't saved${detail === undefined ? "" : ` (${detail})`}`,
  [REASON.importsNotStored]: ({ detail }) =>
    `its model files couldn't be stored on this device${detail === undefined ? "" : ` (${detail})`}, so it can't reopen with them after a reload`,
  [REASON.otherTabLetGo]: "the other tab let it go, so this tab can edit it now",
  [REASON.copyCleared]: ({ detail }) =>
    detail ?? "this browser cleared the world's saved copy, so it's saved again from this tab",
  [REASON.realSetUnread]: ({ subjects, detail }) =>
    `its Real set check can't read set ${subjects.find(isOfficialSet)?.id ?? SOMETHING}'s inventory (${detail ?? "the inventory wasn't read"}), so it shows no Real set match; the next official set you import tries again`,
  [REASON.vehicleWontRun]: ({ subjects, detail }) =>
    detail?.startsWith("it runs, but ")
      ? `${subjects.find((subject) => subject.kind === SUBJECT.catalogItem)?.name ?? SOMETHING} on the rails: ${detail.slice("it runs, but ".length)}`
      : `${subjects.find((subject) => subject.kind === SUBJECT.catalogItem)?.name ?? SOMETHING} won't run on the rails: ${detail ?? "its running gear can't carry it"}`,
  [REASON.partsMoved]: ({ subjects }) => movedText(subjects),
};

function isOfficialSet(subject: Subject): boolean {
  return subject.kind === SUBJECT.officialSet;
}

function sectionName(subject: Subject | undefined): string {
  return subject?.name ?? subject?.id ?? SOMETHING;
}

function loopText(subjects: ReadonlyArray<Subject>): string {
  if (subjects.length <= 1) return `its submodel ${sectionName(subjects[0])} includes itself`;
  const names = subjects.map(sectionName);
  return `its submodels refer to each other in a loop: ${[...names, names[0]].join(" → ")}`;
}

function unreadRecords(count: number | undefined): string {
  if (count === undefined || count === 0) return "";
  return `; ${count === 1 ? "1 part's connector record" : `${count} parts' connector records`} couldn't be read`;
}

function turnText(turn: number | undefined): string {
  switch (turn) {
    case QUARTER_TURN:
      return "press R to turn it";
    case HALF_TURN:
      return "press R twice to turn it";
    case THREE_QUARTER_TURN:
      return "press Shift+R to turn it back";
    default:
      return "turn it to fit";
  }
}

const REMEDIES: Readonly<Record<string, (remedy: Remedy) => string>> = {
  [CORE_REMEDY.turn]: ({ turn }) => turnText(turn),
  [CORE_REMEDY.clear]: ({ subjects }) =>
    `move or delete ${subjects.length === 0 ? "it" : builderNamesOf(subjects)} first`,
  [RAIL_REMEDY.ontoRails]: () => "move it onto the track",
  [RAIL_REMEDY.layTrack]: () => "lay track first",
  [CORE_REMEDY.copyAgain]: () => "download or copy it again",
  [STUDIO_REMEDY.resave]: () =>
    "open it in a current Studio, save it again, and import the new file",
  [STUDIO_REMEDY.importAsLdraw]: () => "rename it to .ldr and import it again",
  [REMEDY.exportAsLdraw]: () =>
    "export it from Studio as LDraw (.mpd) to import its submodels as a layout",
  [REMEDY.tryAgain]: () => "try again",
  [REMEDY.retrySave]: () => "retry the save",
  [REMEDY.exportWorld]: () => "export the world",
  [REMEDY.discardUnsaved]: () => "discard the unsaved edits to go back to its last save",
  [REMEDY.tryInAMinute]: () => "try again in a minute",
  [PLAN_TRACK_REMEDY.markIsolated]: () =>
    "mark it isolated if it has an insulated section or auto-reverser",
  [REMEDY.reopenPlan]: () => "open it again",
  [REMEDY.exportAnotherPlan]: () => "export another plan",
  [REMEDY.openInNewWorld]: () => "open the file in a new world",
  [REMEDY.addToThisWorld]: () =>
    "use File > Add a world or plan file to this world to place it elsewhere",
  [REMEDY.moveAlone]: () => "Ctrl- or Cmd-drag to leave what's on it",
  [REMEDY.undoAndAddToThisWorld]: () =>
    "undo, then use File > Add a world or plan file to this world to place its models and track elsewhere",
  [REMEDY.unlockLayer]: () => "click its lock in Layers to unlock it",
  [REMEDY.showLayer]: () => "click its eye in Layers to show it",
  [REMEDY.changeSelectFilter]: () => "change it under Select to pick this",
  [TRACK_REMEDY.moveTrainOff]: () => "move it off to unlock this track",
};

function isPhrased(code: string): code is PhrasedCode {
  return Object.hasOwn(PHRASES, code);
}

function listedRemedies(remedies: ReadonlyArray<string>): string {
  if (remedies.length <= 2) return remedies.join(REMEDY_JOIN);
  return `${remedies.slice(0, -1).join(", ")}${REMEDY_JOIN}${remedies.at(-1) ?? ""}`;
}

function remedyTexts(remedies: ReadonlyArray<Remedy> | undefined): ReadonlyArray<string> {
  if (remedies === undefined || remedies.length === 0) return NO_REMEDY_TEXTS;
  return remedies.flatMap((remedy) => {
    const phrase = REMEDIES[remedy.code];
    return phrase ? [phrase(remedy)] : [];
  });
}

export function withRemediesText(
  text: string,
  shown: ReadonlyArray<Remedy> | undefined,
  remedies: ReadonlyArray<Remedy>,
): string {
  const before = remedyTexts(shown);
  const tail = before.length === 0 ? "" : `${REMEDY_LEAD}${listedRemedies(before)}`;
  if (tail !== "" && text.includes(tail)) {
    return text.replace(tail, () => `${REMEDY_LEAD}${listedRemedies(remedyTexts(remedies))}`);
  }
  return `${text}${REMEDY_LEAD}${listedRemedies(remedyTexts(remedies.slice(shown?.length ?? 0)))}`;
}

const LEAD_KINDS: ReadonlySet<string> = new Set([SUBJECT.member, SUBJECT.layoutPiece]);

function isLead(subject: Subject): boolean {
  return LEAD_KINDS.has(subject.kind);
}

const MEMBER_LED_TEXT = new WeakMap<Reason, string>();

function unled(reason: Reason, lead: Subject): Reason {
  return { ...reason, subjects: reason.subjects.filter((subject) => subject !== lead) };
}

function memberLedText(reason: Reason, lead: Subject, context: ReasonContext): string {
  const known = context.location === undefined ? MEMBER_LED_TEXT.get(reason) : undefined;
  if (known !== undefined) return known;
  const held = builderName(lead.name ?? lead.id);
  const text = `${held}: ${phrased(unled(reason, lead), { ...context, held })}`;
  if (context.location === undefined) MEMBER_LED_TEXT.set(reason, text);
  return text;
}

export function reasonText(original: Reason, options: ReasonContext = {}): string {
  const reason = locatedReason(original, options.location);
  const context =
    options.showPlace &&
    original.subjects.some((subject) => subject.at !== undefined && subject.name !== undefined)
      ? { ...options, showPlace: false }
      : options;
  const lead = reason.subjects.find(isLead);
  if (lead === undefined) return phrased(reason, context);
  if (lead.kind === SUBJECT.member) return memberLedText(reason, lead, context);
  return `${lead.name ?? lead.id}: ${phrased(unled(reason, lead), context)}`;
}

const NAMES_ITS_FILE: ReadonlySet<string> = new Set([
  REASON.alreadyImported,
  REASON.numberedName,
  REASON.notAModelFile,
  REASON.worldFile,
  REASON.planFile,
  REASON.zipFile,
  REASON.mapFile,
  REASON.besideMap,
  REASON.importCancelled,
]);

function isFile(subject: Subject): boolean {
  return subject.kind === SUBJECT.file;
}

function isNotFile(subject: Subject): boolean {
  return subject.kind !== SUBJECT.file;
}

function phrased(reason: Reason, context: ReasonContext): string {
  if (NAMES_ITS_FILE.has(reason.code) || !reason.subjects.some(isFile)) {
    return textOf(reason, context);
  }
  const rest = { ...reason, subjects: reason.subjects.filter(isNotFile) };
  return `${namesOf(reason.subjects.filter(isFile))}: ${textOf(rest, context)}`;
}

function textOf(reason: Reason, context: ReasonContext): string {
  const said = isPhrased(reason.code) ? PHRASES[reason.code] : null;
  const text =
    said === null
      ? (reason.detail ?? reason.code)
      : typeof said === "string"
        ? said
        : said(reason, context);
  const remedies = remedyTexts(reason.remedies);
  const at = reason.at;
  const where =
    context.showPlace && context.location !== undefined && at !== undefined
      ? context.location(
          at.x / SIXTEENTHS_PER_LDU,
          at.z / SIXTEENTHS_PER_LDU,
          reason.subjects.find((subject) => subject.kind === SUBJECT.placement),
        )
      : null;
  const placed =
    where === null || text.includes(where)
      ? text
      : text.endsWith(".")
        ? `${text.slice(0, -1)} (${where}).`
        : `${text} (${where})`;
  return remedies.length === 0 ? placed : `${placed}${REMEDY_LEAD}${listedRemedies(remedies)}`;
}

const NAMED_AS_TYPED: ReadonlySet<string> = new Set([
  SUBJECT.placement,
  SUBJECT.held,
  SUBJECT.file,
]);

function opensWithItsName(text: string, subjects: ReadonlyArray<Subject>): boolean {
  return subjects.some((subject) => {
    const name = subject.name ?? subject.id;
    return name !== "" && NAMED_AS_TYPED.has(subject.kind) && text.startsWith(name);
  });
}

export function reasonLine(reason: Reason, context: ReasonContext = {}): string {
  const text = reasonText(reason, context);
  if (reason.subjects.some(isLead) || opensWithItsName(text, reason.subjects)) return text;
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}
