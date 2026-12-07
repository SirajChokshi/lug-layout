import type { Reason, Subject } from "@brr/schema/outcome";
import { REASON, type ReasonCode } from "./outcome-codes.ts";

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

const PHRASES: Readonly<Record<ReasonCode, Phrase>> = {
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
  [REASON.looseGeometry]: ({ subjects }) =>
    `${namesOf(subjects)} draws shapes outside any part, which aren't drawn`,
  [REASON.alreadyImported]: "it's already in Your models, so it's held again",
  [REASON.leftOffTables]: ({ subjects }) =>
    `${namesOf(subjects)} no longer ${subjects.length === 1 ? "stands" : "stand"} on a table`,
  [REASON.dragToLay]:
    "drag across the table to lay track, or click an open end's arrow to extend it",
  [REASON.alreadyThereMove]: "the selection is already there",
  [REASON.outsideWorld]: "that's outside the world's range",
  [REASON.numberedName]: ({ detail }) =>
    `the library already has a different ${detail ?? "model with that name"}`,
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
