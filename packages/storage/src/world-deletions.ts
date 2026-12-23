import { injectable } from "inversify";

export interface IWorldDeletions {
  announce(id: string): void;
  listen(deleted: (id: string) => void): () => void;
  close?(): void;
}

interface WorldDeletedChannel {
  postMessage(message: string): void;
  addEventListener(type: "message", listener: (event: MessageEvent<unknown>) => void): void;
  close(): void;
}

const WORLD_DELETED_CHANNEL = "brr-worlds-deleted";

const NOT_LISTENING = (): void => undefined;

function openChannel(): WorldDeletedChannel | null {
  if (typeof globalThis.BroadcastChannel !== "function") return null;
  return new BroadcastChannel(WORLD_DELETED_CHANNEL);
}

@injectable()
export class BroadcastWorldDeletions implements IWorldDeletions {
  private sender: WorldDeletedChannel | null | undefined;

  announce(id: string): void {
    if (this.sender === undefined) this.sender = openChannel();
    this.sender?.postMessage(id);
  }

  close(): void {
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
