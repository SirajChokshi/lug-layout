import { injectable } from "inversify";

export type WorldNotice = "edit-wanted" | "edit-granted" | "edit-ready" | "edit-returned";

export interface IWorldSaves {
  announce(id: string): void;
  listen(id: string, saved: () => void): () => void;
  tell(id: string, notice: WorldNotice, tab: string): void;
  hear(id: string, heard: (notice: WorldNotice, tab: string) => void): () => void;
  close?(): void;
}

interface WorldMessage {
  readonly notice: WorldNotice;
  readonly tab: string;
}

interface WorldSavedChannel {
  postMessage(message: WorldMessage | null, transfer: ReadonlyArray<Transferable>): void;
  addEventListener(type: "message", listener: (event: MessageEvent<unknown>) => void): void;
  close(): void;
}

interface OpenedChannel {
  readonly id: string;
  readonly channel: WorldSavedChannel | null;
}

const WORLD_SAVED_CHANNEL_PREFIX = "brr-world-saved-";
const WORLD_NOTICE_CHANNEL_PREFIX = "brr-world-notice-";
const NO_TRANSFER: ReadonlyArray<Transferable> = [];

const NOT_LISTENING = (): void => undefined;

function openChannel(name: string): WorldSavedChannel | null {
  if (typeof globalThis.BroadcastChannel !== "function") return null;
  return new BroadcastChannel(name);
}

function noticeOf(data: unknown): WorldMessage | null {
  if (typeof data !== "object" || data === null || !("notice" in data) || !("tab" in data)) {
    return null;
  }
  const { notice, tab } = data;
  if (typeof tab !== "string") return null;
  if (
    notice === "edit-wanted" ||
    notice === "edit-granted" ||
    notice === "edit-ready" ||
    notice === "edit-returned"
  ) {
    return { notice, tab };
  }
  return null;
}

@injectable()
export class BroadcastWorldSaves implements IWorldSaves {
  private sender: OpenedChannel | null = null;
  private teller: OpenedChannel | null = null;
  private closed = false;

  announce(id: string): void {
    if (this.closed) {
      const channel = openChannel(`${WORLD_SAVED_CHANNEL_PREFIX}${id}`);
      channel?.postMessage(null, NO_TRANSFER);
      channel?.close();
      return;
    }
    if (this.sender?.id !== id) {
      this.sender?.channel?.close();
      this.sender = { id, channel: openChannel(`${WORLD_SAVED_CHANNEL_PREFIX}${id}`) };
    }
    this.sender.channel?.postMessage(null, NO_TRANSFER);
  }

  close(): void {
    this.closed = true;
    this.sender?.channel?.close();
    this.teller?.channel?.close();
    this.sender = null;
    this.teller = null;
  }

  listen(id: string, saved: () => void): () => void {
    const channel = openChannel(`${WORLD_SAVED_CHANNEL_PREFIX}${id}`);
    channel?.addEventListener("message", saved);
    return channel ? () => channel.close() : NOT_LISTENING;
  }

  tell(id: string, notice: WorldNotice, tab: string): void {
    if (this.closed) return;
    if (this.teller?.id !== id) {
      this.teller?.channel?.close();
      this.teller = { id, channel: openChannel(`${WORLD_NOTICE_CHANNEL_PREFIX}${id}`) };
    }
    this.teller.channel?.postMessage({ notice, tab }, NO_TRANSFER);
  }

  hear(id: string, heard: (notice: WorldNotice, tab: string) => void): () => void {
    const channel = openChannel(`${WORLD_NOTICE_CHANNEL_PREFIX}${id}`);
    if (!channel) return NOT_LISTENING;
    channel.addEventListener("message", (event) => {
      const message = noticeOf(event.data);
      if (message) heard(message.notice, message.tab);
    });
    return () => channel.close();
  }
}
