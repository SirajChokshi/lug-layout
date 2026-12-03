import type { IEditorCamera } from "../camera/editor-camera.ts";
import type { ITrainPlay } from "./train-play.ts";

export function followTrain(camera: IEditorCamera, play: ITrainPlay, on: boolean): void {
  play.follow(on ? (x, z) => camera.lookAt(x, z, false) : null);
}

export function followUntilFramed(camera: IEditorCamera, play: ITrainPlay): () => void {
  followTrain(camera, play, true);
  const stopListening = camera.subscribeFraming(() => {
    if (play.snapshot().status === "running") followTrain(camera, play, false);
  });
  return () => {
    stopListening();
    followTrain(camera, play, false);
  };
}
