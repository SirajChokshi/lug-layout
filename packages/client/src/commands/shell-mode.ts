import type { IEditorCamera } from "../camera/editor-camera.ts";
import type { EditorMode, IEditor } from "../edit/editor.ts";
import type { ITrainPlay, PlaySnapshot } from "../play/train-play.ts";

export type ShellMode = "build" | "plan" | "play";

export const SHELL_MODES: ReadonlyArray<ShellMode> = ["build", "plan", "play"];

export function shellModeForTool(chosen: ShellMode, tool: EditorMode): ShellMode {
  if (tool === "table") return "plan";
  return chosen === "play" && tool !== "select" ? "build" : chosen;
}

export function shownShellMode(chosen: ShellMode, play: PlaySnapshot): ShellMode {
  return play.status === "idle" ? chosen : "play";
}

export function shellModeOffered(mode: ShellMode, play: PlaySnapshot | undefined): boolean {
  return mode === "play" || play?.status !== "loading";
}

export function enterShellMode(
  mode: ShellMode,
  from: ShellMode,
  editor: IEditor,
  camera: IEditorCamera,
  play: ITrainPlay,
): void {
  if (mode === "play") {
    void play.start();
    camera.setMode("orbit");
    return;
  }
  play.stop();
  if (mode === "build") editor.setTableTool(false);
  if (mode === "plan" && from !== "plan" && editor.snapshot().mode === "track")
    editor.chooseItem(null);
  camera.setMode(mode === "plan" ? "plan" : "orbit");
}

export function leavePlayForTool(editor: IEditor, play: ITrainPlay): void {
  if (editor.snapshot().mode !== "select") play.stop();
}
