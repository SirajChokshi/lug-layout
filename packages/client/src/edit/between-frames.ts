const SLOW_FRAME_GAP_MS = 50;

export type BetweenFramesWork = () => boolean;

export class BetweenFrames {
  private readonly channel = new MessageChannel();
  private lastFrameMs: number | null = null;
  private lastGapMs = 0;
  private wanted = false;
  private posted = false;

  constructor(private readonly work: BetweenFramesWork) {
    this.channel.port1.start();
  }

  frame(startMs: number): void {
    this.lastGapMs = this.lastFrameMs === null ? 0 : startMs - this.lastFrameMs;
    this.lastFrameMs = startMs;
  }

  continueIfSlow(): void {
    if (this.lastGapMs <= SLOW_FRAME_GAP_MS) return;
    this.wanted = true;
    this.post();
  }

  cancel(): void {
    this.wanted = false;
  }

  private post(): void {
    if (this.posted) return;
    this.posted = true;
    this.channel.port1.addEventListener("message", this.run);
    this.channel.port2.postMessage(null);
  }

  private readonly run = (): void => {
    this.posted = false;
    if (this.wanted) {
      this.wanted = false;
      if (this.work()) this.continueIfSlow();
    }
    if (!this.posted) this.channel.port1.removeEventListener("message", this.run);
  };
}
