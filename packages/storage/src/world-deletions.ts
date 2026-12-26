import { injectable } from "inversify";

export interface IWorldDeletions {
  announce(id: string): void;
  listen(deleted: (id: string) => void): () => void;
  close?(): void;
}

interface WorldDeletedChannel {
  postMessage(message: string, transfer: ReadonlyArray<Transferable>): void;
  addEventListener(type: "message", listener: (event: MessageEvent<unknown>) => void): void;
  close(): void;
}

const WORLD_DELETED_CHANNEL = "brr-worlds-deleted";
const NO_TRANSFER: ReadonlyArray<Transferable> = [];

const NOT_LISTENING = (): void => undefined;

function openChannel(): WorldDeletedChannel | null {
  if (typeof globalThis.BroadcastChannel !== "function") return null;
  return new BroadcastChannel(WORLD_DELETED_CHANNEL);
}

@injectable()
export class BroadcastWorldDeletions implements IWorldDeletions {
  private sender: WorldDeletedChannel | null | undefined;
  private closed = false;

  announce(id: string): void {
    if (this.closed) {
      const channel = openChannel();
      channel?.postMessage(id, NO_TRANSFER);
      channel?.close();
      return;
    }
    if (this.sender === undefined) this.sender = openChannel();
    this.sender?.postMessage(id, NO_TRANSFER);
  }

  close(): void {
    this.closed = true;
    this.sender?.close();
    this.sender = undefined;
  }

  listen(deleted: (id: string) => void): () => void {
    const channel = openChannel();
    if (!channel) return NOT_LISTENING;
    channel.addEventListener("message", (event) => {
      if (typeof event.data === "string") deleted(event.data);
    });
    return () => channel.close();
  }
}
