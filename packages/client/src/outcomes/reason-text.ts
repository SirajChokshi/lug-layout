import type { Reason } from "@brr/schema/outcome";
import { REASON, type ReasonCode } from "./outcome-codes.ts";

type Phrase = string | ((reason: Reason) => string);

function counted(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function fileName({ subjects }: Reason): string {
  return subjects[0]?.name ?? "the file";
}

function otherNames({ subjects }: Reason): string {
  return subjects
    .slice(1)
    .map((subject) => subject.name ?? subject.id)
    .join(", ");
}

const PHRASES: Readonly<Record<ReasonCode, Phrase>> = {
  [REASON.explained]: ({ detail }) => detail ?? "it was refused",
  [REASON.editorLoading]: "the editor is still loading",
  [REASON.readOnly]: "this world is open in another tab, so this tab can only look",
  [REASON.playing]: "leave Play first (Shift+P)",
  [REASON.notPlaying]: "Play isn't running: press Shift+P to start it",
  [REASON.derailed]: "the train is off the rails: press E to put it back",
  [REASON.notDerailed]: "every train is on the rails",
  [REASON.noTrack]: "no track is laid",
  [REASON.noTrain]:
    "no train is on the rails: hold a train over the track and click to set it down",
  [REASON.studChecks]: "the stud checks are still running",
  [REASON.trainStopped]: "the train is already stopped",
  [REASON.topSpeed]: "the train is already at top speed that way",
  [REASON.nothingSelected]: "nothing is selected",
  [REASON.selectOne]: ({ subjects }) =>
    `it works on one selected item, and ${counted(subjects.length, "is", "are")} selected; copy and paste repeat a group`,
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
  [REASON.importRefused]: (reason) =>
    `${fileName(reason)}: ${reason.detail ?? "it can't be imported"}`,
  [REASON.partsNotDrawn]: (reason) =>
    `${fileName(reason)}: ${reason.detail ?? "some of its parts aren't drawn"}; its Import report in the World panel lists them`,
  [REASON.notAModelFile]: (reason) =>
    `${fileName(reason)} isn't a model file: import LDraw (.ldr, .mpd) or Studio (.io) files`,
  [REASON.worldFile]: (reason) =>
    `${fileName(reason)} is a world file: open it with World, Import .brr.zip`,
  [REASON.importRunning]: "an import is still running",
  [REASON.importCancelled]: (reason) => `${fileName(reason)}: you cancelled its import`,
  [REASON.listedAs]: (reason) =>
    `${fileName(reason)} is listed as ${reason.detail ?? fileName(reason)}, because Your models already has a different ${fileName(reason)}`,
  [REASON.alreadyImported]: (reason) => `${fileName(reason)} is already in Your models`,
  [REASON.heldOfImported]: (reason) =>
    `${fileName(reason)} is held; ${otherNames(reason)} ${reason.subjects.length === 2 ? "is" : "are"} in your hotbar and Your models`,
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
