import type { RpcPort } from "./rpc-endpoint.ts";

interface LoopbackEvent {
  data: unknown;
}

type LoopbackListener = (event: LoopbackEvent) => void;

class LoopbackPort implements RpcPort {
  private peer: LoopbackPort | null = null;
  private readonly listeners: LoopbackListener[] = [];
  private readonly events: LoopbackEvent[] = [];
  private depth = 0;

  join(peer: LoopbackPort): void {
    this.peer = peer;
  }

  postMessage(message: unknown): void {
    const peer = this.peer;
    if (!peer) throw new Error("a loopback port posted before it was joined");
    peer.deliver(message);
  }

  addEventListener(_type: "message", listener: LoopbackListener): void {
    this.listeners.push(listener);
  }

  private deliver(message: unknown): void {
    const depth = this.depth++;
    const event = this.events[depth] ?? { data: undefined };
    this.events[depth] = event;
    event.data = message;
    try {
      const { listeners } = this;
      for (let l = 0; l < listeners.length; l++) listeners[l]?.(event);
    } finally {
      event.data = undefined;
      this.depth = depth;
    }
  }
}

export function loopbackPorts(): readonly [RpcPort, RpcPort] {
  const near = new LoopbackPort();
  const far = new LoopbackPort();
  near.join(far);
  far.join(near);
  return [near, far];
}
