import type { PlaySnapshot, ShellMode } from "@brr/client";
import { shortcutText } from "./keys.tsx";

const MODE_NAMES: Readonly<Record<ShellMode, string>> = {
  build: "Build",
  plan: "Plan",
  play: "Play",
};

export function PlayLeaveButton({
  play,
  returnTo,
  onLeave,
}: {
  readonly play: PlaySnapshot;
  readonly returnTo: ShellMode;
  readonly onLeave: () => void;
}) {
  const running = play.status === "running";
  return (
    <button
      type="button"
      className={running ? undefined : "play-primary"}
      data-action="stop-play"
      disabled={play.status === "loading"}
      onClick={onLeave}
    >
      {running
        ? `Leave play (${shortcutText("play")})`
        : `Back to ${MODE_NAMES[returnTo]} (${shortcutText("play")})`}
    </button>
  );
}
