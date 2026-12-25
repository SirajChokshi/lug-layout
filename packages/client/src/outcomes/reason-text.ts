import { LABEL_AT, PLAN_TRACK_REASON, PLAN_TRACK_REMEDY, placementLabel } from "@brr/domain";
import { SIXTEENTHS_PER_LDU } from "@brr/math";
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

export interface ReasonContext {
  readonly held?: string;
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
  if (subject?.name === undefined) return fallback;
  const name = builderName(subject.name);
  if (subject.at === undefined) return name;
  const { x, z } = subject.at;
  return placementLabel(LABEL_AT, name, x / SIXTEENTHS_PER_LDU, z / SIXTEENTHS_PER_LDU);
}

function otherName(subject: Subject | undefined, context: ReasonContext): string {
  const name = nameOf(subject);
  return subject?.name !== undefined && name === context.held ? `another ${name}` : name;
}

function isHiddenLayer(subject: Subject): boolean {
  return subject.kind === SUBJECT.hiddenLayer;
}

function isNotHiddenLayer(subject: Subject): boolean {
  return subject.kind !== SUBJECT.hiddenLayer;
}

export function onHiddenLayer(layer: Subject | undefined): string {
  return layer === undefined ? "" : ` on hidden layer "${layer.name ?? SOMETHING}"`;
}

function whereHidden(subjects: ReadonlyArray<Subject>): string {
  return onHiddenLayer(subjects.find(isHiddenLayer));
}

function hiddenNamed(subjects: ReadonlyArray<Subject>, context: ReasonContext): string {
  const placed = subjects.filter(isNotHiddenLayer);
  const names = placed.length === 1 ? otherName(placed[0], context) : builderNamesOf(placed);
  return `${names}${whereHidden(subjects)}`;
}

function overlapText(subjects: ReadonlyArray<Subject>, context: ReasonContext): string {
  const [model, piece] = subjects.filter(isNotHiddenLayer);
  const other = `${otherName(model, context)}${whereHidden(subjects)}`;
  if (piece?.name === undefined) return `overlaps ${other}`;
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

const LISTED_NAMES = 3;

function namesOf(subjects: ReadonlyArray<Subject>): string {
  const names = subjects.map((subject) => subject.name ?? subject.id);
  const shown = names.slice(0, LISTED_NAMES);
  const more = names.length - shown.length;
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

function tallied(entries: ReadonlyArray<string>): string {
  const counts = new Map<string, number>();
  for (const entry of entries) counts.set(entry, (counts.get(entry) ?? 0) + 1);
  return [...counts.keys()]
    .toSorted(byCodePoint)
    .map((entry) => {
      const count = counts.get(entry) ?? 1;
      return count === 1 ? entry : `${entry} ×${count}`;
    })
    .join(", ");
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

const PHRASES: Readonly<Record<PhrasedCode, Phrase>> = {
  [REASON.explained]: ({ detail }) => detail ?? "it was refused",
  [REASON.failed]: ({ detail }) => detail ?? "it failed",
  [REASON.partNotInLibrary]: ({ subjects }) =>
    `${namesOf(subjects)} ${isAre(subjects)} not in the LDraw library`,
  [REASON.partSubfileMissing]: ({ subjects, detail }) =>
    `${namesOf(subjects)} needs ${detail ?? "a sub-file"}, which isn't in the LDraw library`,
  [REASON.partUnofficial]: ({ subjects }) =>
    `${namesOf(subjects)} ${isAre(subjects)} unofficial LDraw parts that aren't on the allowlist`,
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
  [REASON.leftOffTables]: ({ subjects }) =>
    `${namesOf(subjects)} no longer ${subjects.length === 1 ? "stands" : "stand"} on a table`,
  [REASON.dragToLay]:
    "drag across the table to lay track, or click an open end's arrow to extend it",
  [REASON.alreadyThereMove]: "the selection is already there",
  [REASON.outsideWorld]: "that's outside the world's range",
  [REASON.numberedName]: (reason) =>
    `${fileName(reason)} is listed as ${reason.detail ?? fileName(reason)}, because Your models already has a different ${fileName(reason)}`,
  [REASON.historyPerWorld]:
    "undo history starts again in each world you open; your changes there are saved",
  [REASON.historyAfterLoad]:
    "undo history starts again when the page loads; your earlier changes are saved",
  [REASON.planFileLeavesOut]: ({ detail }) =>
    `a plan file holds the plan's models, track, print sheets and event, so ${detail ?? "it leaves the rest out"}; export the world (.brr.zip) to keep everything`,
  [REASON.kitLeavesOut]: ({ detail }) =>
    `a kit carries parts and track only, so ${detail ?? "it leaves the rest out"}`,
  [REASON.storageUnavailable]: "this browser isn't letting the app store worlds",
  [REASON.storageFull]:
    "this browser's storage for the site is full, even after freeing its cached part files; the edits stay in this tab and are saved with the next change",
  [REASON.savesItself]:
    "every change is saved in this browser as you go; File > Export the world (.brr.zip) makes a file to keep or share",
  [REASON.editorLoading]: "the editor is still loading",
  [REASON.readOnly]: "this world is open in another tab, so this tab can only look",
  [REASON.stillOpening]: "this world is still opening, so editing starts once every model is in",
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
  [REASON.notMovable]: "trains on the rails can't be moved, copied or grouped this way yet",
  [REASON.dragging]: "finish the drag first",
  [REASON.notSelecting]: "it works in Select: press Esc first",
  [REASON.nothingToRotate]: "hold a part or select a model to turn it",
  [REASON.nothingHeld]: "nothing is held: pick a part from the library first",
  [REASON.noHeldSwitch]: "no switch is held",
  [REASON.noHeldTrack]: "no track piece is held",
  [REASON.noOpenEnd]: "no open track end is picked: press T and point at an end",
  [REASON.noOpenEndsLaid]:
    "there's no open track end yet: in Draw track (T), drag on the table to lay track",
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
  [REASON.trackLocked]: ({ subjects }) =>
    `the track there is on locked layer "${subjects[0]?.name ?? SOMETHING}"`,
  [REASON.replaceLocked]: ({ subjects }) =>
    `${builderName(subjects[0]?.name ?? "the plate under it")} is on locked layer "${subjects[1]?.name ?? SOMETHING}", so it can't be replaced`,
  [REASON.standsOnHidden]: ({ subjects }, context) =>
    `it stands on ${hiddenNamed(subjects, context)}`,
  [REASON.joinsHidden]: ({ subjects }, context) => `it joins ${hiddenNamed(subjects, context)}`,
  [REASON.replaceStrands]: ({ subjects }) =>
    `can't replace the plates under it: ${builderNamesOf(subjects)} would be left without support`,
  [REASON.belowTable]: "would go below the table",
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
  [STUDIO_REASON.encrypted]: "it's an encrypted file from an older Studio",
  [STUDIO_REASON.noModel]: "the Studio file has no model in it",
  [WORLD_FILE_REASON.empty]: "the file is empty",
  [WORLD_FILE_REASON.incomplete]: "the file is incomplete: it was cut short",
  [WORLD_FILE_REASON.notSaved]: "it isn't a file Brick Railroad saved",
  [WORLD_FILE_REASON.damaged]: "the file is damaged",
  [REASON.unsavedEdits]: ({ subjects, detail }) =>
    `"${subjects[0]?.name ?? SOMETHING}" has edits that weren't saved${detail === undefined ? "" : ` (${detail})`}`,
  [REASON.importsNotStored]: ({ detail }) =>
    `its model files couldn't be stored on this device${detail === undefined ? "" : ` (${detail})`}, so it can't reopen with them after a reload`,
  [REASON.otherTabLetGo]: "the other tab let it go, so this tab can edit it now",
  [REASON.copyCleared]: ({ detail }) =>
    detail ?? "this browser cleared the world's saved copy, so it's saved again from this tab",
  [REASON.realSetUnread]: ({ subjects, detail }) =>
    `its Real set check can't read set ${subjects.find(isOfficialSet)?.id ?? SOMETHING}'s inventory (${detail ?? "the inventory wasn't read"}), so it shows no Real set match; the next official set you import tries again`,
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
  [REMEDY.unlockLayer]: () => "click its lock in Layers to unlock it",
  [REMEDY.showLayer]: () => "click its eye in Layers to show it",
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

const LEAD_KINDS: ReadonlySet<string> = new Set([SUBJECT.member, SUBJECT.layoutPiece]);

function isLead(subject: Subject): boolean {
  return LEAD_KINDS.has(subject.kind);
}

const MEMBER_LED_TEXT = new WeakMap<Reason, string>();

function unled(reason: Reason, lead: Subject): Reason {
  return { ...reason, subjects: reason.subjects.filter((subject) => subject !== lead) };
}

function memberLedText(reason: Reason, lead: Subject): string {
  const known = MEMBER_LED_TEXT.get(reason);
  if (known !== undefined) return known;
  const held = builderName(lead.name ?? lead.id);
  const text = `${held}: ${phrased(unled(reason, lead), { held })}`;
  MEMBER_LED_TEXT.set(reason, text);
  return text;
}

export function reasonText(reason: Reason, context: ReasonContext = {}): string {
  const lead = reason.subjects.find(isLead);
  if (lead === undefined) return phrased(reason, context);
  if (lead.kind === SUBJECT.member) return memberLedText(reason, lead);
  return `${lead.name ?? lead.id}: ${phrased(unled(reason, lead), context)}`;
}

const NAMES_ITS_FILE: ReadonlySet<string> = new Set([
  REASON.alreadyImported,
  REASON.numberedName,
  REASON.notAModelFile,
  REASON.worldFile,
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
  return remedies.length === 0 ? text : `${text}${REMEDY_LEAD}${listedRemedies(remedies)}`;
}

export function reasonLine(reason: Reason, context: ReasonContext = {}): string {
  const text = reasonText(reason, context);
  if (reason.subjects.some(isLead)) return text;
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}
