import type { ILinkProgressShare } from "./link-progress.ts";

export class Peers implements ILinkProgressShare {
  shared = 0;
  private readonly listeners: Array<() => void> = [];

  share(): void {
    this.shared += 1;
  }

  listen(listener: () => void): void {
    this.listeners.push(listener);
  }

  deliverShare(): void {
    for (const listener of this.listeners) listener();
  }
}

const encoder = new TextEncoder();

export function pacedBody(
  chunks: ReadonlyArray<string>,
  everyMs: number,
): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      chunks.forEach((chunk, i) => {
        setTimeout(
          () => {
            controller.enqueue(encoder.encode(chunk));
            if (i === chunks.length - 1) controller.close();
          },
          everyMs * (i + 1),
        );
      });
    },
  });
}
