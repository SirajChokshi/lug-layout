interface RpcMessageEvent {
  readonly data: unknown;
}

export interface RpcPort {
  postMessage(message: unknown, transfer: Transferable[]): void;
  addEventListener(type: "message", listener: (event: RpcMessageEvent) => void): void;
  onFailure?(listener: (reason: string) => void): void;
  terminate?(): void;
}

export interface RpcProtocol {
  readonly name: string;
  readonly version: number;
}

export interface RpcEnvelope<Body> {
  readonly protocol: string;
  readonly version: number;
  readonly id: number;
  readonly replyTo: number;
  readonly body: Body;
}

const NO_REPLY = 0;

interface Pending<Receive> {
  readonly resolve: (body: Receive) => void;
  readonly reject: (reason: Error) => void;
}

export function isEnvelope(value: unknown): value is RpcEnvelope<unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    "protocol" in value &&
    "version" in value &&
    "id" in value &&
    "replyTo" in value &&
    "body" in value
  );
}

interface Outgoing<Body> {
  protocol: string;
  version: number;
  id: number;
  replyTo: number;
  body: Body | undefined;
}

const NO_TRANSFER: Transferable[] = [];

export class RpcEndpoint<Send, Receive> {
  private nextId = 1;
  private readonly pending = new Map<number, Pending<Receive>>();
  private handler: ((body: Receive, id: number) => void) | undefined;
  private closed: Error | undefined;
  private readonly outgoing: Outgoing<Send>;

  constructor(
    private readonly port: RpcPort,
    private readonly protocol: RpcProtocol,
  ) {
    this.outgoing = {
      protocol: protocol.name,
      version: protocol.version,
      id: 0,
      replyTo: NO_REPLY,
      body: undefined,
    };
    port.addEventListener("message", (event) => this.receive(event.data));
  }

  listen(handler: (body: Receive, id: number) => void): void {
    this.handler = handler;
  }

  post(body: Send, transfer: Transferable[] = NO_TRANSFER): void {
    this.send(NO_REPLY, body, transfer);
  }

  request(body: Send, transfer: Transferable[] = NO_TRANSFER): Promise<Receive> {
    if (this.closed) return Promise.reject(this.closed);
    const id = this.send(NO_REPLY, body, transfer);
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }

  close(reason: Error): void {
    this.closed = reason;
    for (const { reject } of this.pending.values()) reject(reason);
    this.pending.clear();
  }

  reply(to: number, body: Send, transfer: Transferable[] = NO_TRANSFER): void {
    this.send(to, body, transfer);
  }

  private send(replyTo: number, body: Send, transfer: Transferable[]): number {
    const id = this.nextId++;
    const envelope = this.outgoing;
    envelope.id = id;
    envelope.replyTo = replyTo;
    envelope.body = body;
    this.port.postMessage(envelope, transfer);
    envelope.body = undefined;
    return id;
  }

  private receive(data: unknown): void {
    if (!isEnvelope(data)) throw new Error(`${this.protocol.name}: message is not an rpc envelope`);
    if (data.protocol !== this.protocol.name || data.version !== this.protocol.version) {
      throw new Error(
        `${this.protocol.name} v${this.protocol.version} received ${String(data.protocol)} v${String(data.version)}`,
      );
    }
    const body = data.body as Receive;
    const { id, replyTo } = data;
    const pending = this.pending.get(replyTo);
    if (pending) {
      this.pending.delete(replyTo);
      pending.resolve(body);
      return;
    }
    this.handler?.(body, id);
  }
}
