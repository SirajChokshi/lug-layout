import { injectable } from "inversify";

export interface IWorldSaves {
  announce(id: string): void;
  listen(id: string, saved: () => void): () => void;
  close?(): void;
}

interface WorldSavedChannel {
  postMessage(message: null, transfer: ReadonlyArray<Transferable>): void;
  addEventListener(type: "message", listener: () => void): void;
  close(): void;
}

const WORLD_SAVED_CHANNEL_PREFIX = "brr-world-saved-";
const NO_TRANSFER: ReadonlyArray<Transferable> = [];

const NOT_LISTENING = (): void => undefined;

function openChannel(id: string): WorldSavedChannel | null {
  if (typeof globalThis.BroadcastChannel !== "function") return null;
  return new BroadcastChannel(`${WORLD_SAVED_CHANNEL_PREFIX}${id}`);
}

@injectable()
export class BroadcastWorldSaves implements IWorldSaves {
  private sender: { readonly id: string; readonly channel: WorldSavedChannel | null } | null = null;
  private closed = false;

  announce(id: string): void {
    if (this.closed) {
      const channel = openChannel(id);
      channel?.postMessage(null, NO_TRANSFER);
      channel?.close();
      return;
    }
    if (this.sender?.id !== id) {
      this.sender?.channel?.close();
      this.sender = { id, channel: openChannel(id) };
    }
    this.sender.channel?.postMessage(null, NO_TRANSFER);
  }

  close(): void {
    this.closed = true;
    this.sender?.channel?.close();
    this.sender = null;
  }

  listen(id: string, saved: () => void): () => void {
    const channel = openChannel(id);
    if (!channel) return NOT_LISTENING;
    channel.addEventListener("message", saved);
    return () => channel.close();
  }
}
