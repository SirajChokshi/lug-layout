import type { Reason, Subject } from "@brr/schema/outcome";
import { REASON, SUBJECT, type ReasonCode } from "./outcome-codes.ts";

type Phrase = string | ((reason: Reason) => string);

const LISTED_NAMES = 3;

function namesOf(subjects: ReadonlyArray<Subject>): string {
  const names = subjects.map((subject) => subject.name ?? subject.id);
  const shown = names.slice(0, LISTED_NAMES);
  const more = names.length - shown.length;
  if (more > 0) return `${shown.join(", ")} and ${more.toLocaleString("en")} more`;
  if (shown.length <= 1) return shown[0] ?? "";
  return `${shown.slice(0, -1).join(", ")} and ${shown.at(-1) ?? ""}`;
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

function inFile(phrase: (reason: Reason) => string): (reason: Reason) => string {
  return (reason) => {
    const files = reason.subjects.filter((subject) => subject.kind === SUBJECT.file);
    if (files.length === 0) return phrase(reason);
    const subjects = reason.subjects.filter((subject) => subject.kind !== SUBJECT.file);
    return `${namesOf(files)}: ${phrase({ ...reason, subjects })}`;
  };
}

const PHRASES: Readonly<Record<ReasonCode, Phrase>> = {
  [REASON.explained]: ({ detail }) => detail ?? "it was refused",
  [REASON.failed]: ({ detail }) => detail ?? "it failed",
  [REASON.partNotInLibrary]: inFile(
    ({ subjects }) => `${namesOf(subjects)} ${isAre(subjects)} not in the LDraw library`,
  ),
  [REASON.partSubfileMissing]: inFile(
    ({ subjects, detail }) =>
      `${namesOf(subjects)} needs ${detail ?? "a sub-file"}, which isn't in the LDraw library`,
  ),
  [REASON.partUnofficial]: inFile(
    ({ subjects }) =>
      `${namesOf(subjects)} ${isAre(subjects)} unofficial LDraw parts that aren't on the allowlist`,
  ),
  [REASON.partRefused]: inFile(
    ({ subjects, detail }) =>
      `${namesOf(subjects)} wasn't drawn: ${detail ?? "it couldn't be read"}`,
  ),
  [REASON.unknownColour]: inFile(
    ({ subjects }) =>
      `${namesOf(subjects)} ${subjects.length === 1 ? "isn't an LDraw colour" : "aren't LDraw colours"}`,
  ),
  [REASON.looseGeometry]: inFile(
    ({ subjects }) => `${namesOf(subjects)} draws shapes outside any part, which aren't drawn`,
  ),
  [REASON.alreadyImported]: ({ subjects }) =>
    `${namesOf(subjects)} ${isAre(subjects)} already in Your models, so ${subjects.length === 1 ? "it isn't" : "they aren't"} added again`,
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
  [REASON.savesItself]:
    "every change is saved in this browser as you go; Export .brr.zip makes a file to keep or share",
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
  [REASON.trainStopped]: "the train is already stopped",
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
  [REASON.noTrackChoice]:
    "there's nothing to choose between: pick an open end or hold a piece that comes in sizes",
  [REASON.notDrawingTrack]: "it works while drawing track: press T first",
  [REASON.noGap]: "there's no gap that track pieces can close",
  [REASON.atTableHeight]: "the track is already at table height",
  [REASON.heightWhileDrawing]:
    "PageUp and PageDown set the height of track you're drawing (press T); placed track and models keep their height for now",
  [REASON.emptyClipboard]: "nothing is copied yet: select something and press Ctrl+C",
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
  [REASON.importRefused]: inFile(({ detail }) => detail ?? "it can't be imported"),
  [REASON.partMeshUnloaded]: inFile(
    ({ subjects }) => `the part bundle didn't send the mesh of ${namesOf(subjects)}. Try again`,
  ),
  [REASON.notAModelFile]: ({ subjects }) =>
    `${itOrNames(subjects)} isn't a model file: import LDraw (.ldr, .mpd) or Studio (.io) files`,
  [REASON.worldFile]: ({ subjects }) =>
    `${subjects.length === 0 ? "it's" : `${namesOf(subjects)} is`} a world file: open it with World, Import .brr.zip`,
  [REASON.importRunning]: "an import is still running",
  [REASON.replaceOtherAuthor]: inFile(
    ({ subjects, detail }) =>
      `${namesOf(subjects)} on the table ${detail ? `is by ${detail}` : "states no author"}, not this file's author, so no replace was offered: select it and choose Replace with… to swap it`,
  ),
  [REASON.replaceOtherName]: inFile(
    ({ subjects }) =>
      `${namesOf(subjects)} on the table has another file name, so no replace was offered: select it and choose Replace with… to swap it`,
  ),
  [REASON.importCancelled]: ({ subjects }) =>
    subjects.length === 0
      ? "you cancelled the import"
      : `${namesOf(subjects)}: you cancelled ${subjects.length === 1 ? "its" : "their"} import`,
  [REASON.studioLineNotRead]: inFile(
    ({ subjects }) =>
      `${namesOf(subjects)} of the Studio file ${subjects.length === 1 ? "is a part line" : "are part lines"} without the fields a part line needs, so ${subjects.length === 1 ? "that part isn't" : "those parts aren't"} in the model`,
  ),
  [REASON.heldOfImported]: ({ subjects }) => {
    const others = subjects.slice(1);
    return `${namesOf(subjects.slice(0, 1))} is held; ${namesOf(others)} ${isAre(others)} in Your models`;
  },
  [REASON.otherTabLetGo]: "the other tab let it go, so this tab can edit it now",
  [REASON.copyCleared]: ({ detail }) =>
    detail ?? "this browser cleared the world's saved copy, so it's saved again from this tab",
  [REASON.partsMoved]: ({ detail }) =>
    detail ?? "some of its parts have moved in the LDraw library",
  [REASON.partsUnloaded]: ({ detail }) =>
    detail ?? "some placements couldn't be loaded; they're kept in the world file",
};

function isReasonCode(code: string): code is ReasonCode {
  return Object.hasOwn(PHRASES, code);
}

export function reasonText(reason: Reason): string {
  if (isReasonCode(reason.code)) {
    const phrase = PHRASES[reason.code];
    return typeof phrase === "string" ? phrase : phrase(reason);
  }
  return reason.detail ?? reason.code;
}
