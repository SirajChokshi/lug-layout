import type { IEditor, ITrainPlay } from "@brr/client";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Icon } from "./icons/icon.tsx";
import { attachLayoutSound, LayoutSound } from "./layout-sound.ts";

export function SoundToggle({
  editor,
  play,
  compact,
}: {
  readonly editor: IEditor;
  readonly play: ITrainPlay;
  readonly compact: boolean;
}) {
  const [sound] = useState(() => new LayoutSound());
  const state = useSyncExternalStore(sound.subscribe, sound.snapshot);
  useEffect(() => attachLayoutSound(sound, editor, play), [sound, editor, play]);
  return (
    <button
      type="button"
      data-action="toggle-sound"
      aria-pressed={state.on}
      data-join-sounds={state.joins}
      data-train-sounds={state.train}
      title={state.on ? "Turn off join and train sounds" : "Turn on join and train sounds"}
      onClick={() => sound.setOn(!state.on)}
    >
      <Icon name={state.on ? "sound-on" : "sound-off"} />
      <span className={compact ? "visually-hidden" : undefined}>Sound</span>
    </button>
  );
}
