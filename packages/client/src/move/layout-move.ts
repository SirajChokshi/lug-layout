import { LAYOUT_MOVE_PROTOCOL, RpcEndpoint } from "@brr/rpc";
import {
  STORED_DATA,
  StoredDataSourceGone,
  type BringProgress,
  type BroughtLayouts,
  type IStoredData,
  type StoredDatabase,
  type StoredDataSource,
  type StoredPage,
  type StoredPosition,
  type StoredSettings,
} from "@brr/storage";
import { inject, injectable } from "inversify";

type MoveRequest =
  | { readonly kind: "databases" }
  | { readonly kind: "page"; readonly database: string; readonly after: StoredPosition | null }
  | { readonly kind: "settings" }
  | { readonly kind: "finished"; readonly layouts: BroughtLayouts }
  | { readonly kind: "gaveUp"; readonly message: string };

type MoveReply =
  | { readonly kind: "databases"; readonly databases: ReadonlyArray<StoredDatabase> }
  | { readonly kind: "page"; readonly page: StoredPage }
  | { readonly kind: "settings"; readonly settings: StoredSettings }
  | { readonly kind: "noted" }
  | { readonly kind: "failed"; readonly message: string };

export type LayoutMoveState =
  | { readonly kind: "idle" }
  | { readonly kind: "moving"; readonly progress: BringProgress | null }
  | { readonly kind: "moved"; readonly layouts: BroughtLayouts }
  | { readonly kind: "failed"; readonly message: string };

export interface ILayoutMove {
  readonly state: LayoutMoveState;
  subscribe(listener: () => void): () => void;
  layoutsHere(): Promise<number>;
  send(newAddress: string): void;
  receive(formerAddress: string): () => void;
}

const PORT = "brr.layoutMove.port";
const REPLY_TIMEOUT_MS = 60_000;
const OFFER_INTERVAL_MS = 250;
export const ARRIVALS_SEARCH = "?page=arrivals";

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function answered<T>(reply: Promise<T>, failure: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new StoredDataSourceGone(failure)), REPLY_TIMEOUT_MS);
    void reply.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

class FormerAddressData implements StoredDataSource {
  constructor(private readonly endpoint: RpcEndpoint<MoveRequest, MoveReply>) {}

  private async ask<Kind extends MoveReply["kind"]>(
    request: MoveRequest,
    kind: Kind,
  ): Promise<Extract<MoveReply, { kind: Kind }>> {
    const reply = await answered(
      this.endpoint.request(request),
      "The old address stopped answering. Keep its tab open while your layouts move.",
    );
    if (reply.kind === "failed") throw new Error(reply.message);
    if (reply.kind !== kind) throw new Error(`the old address answered ${request.kind} wrongly`);
    return reply as Extract<MoveReply, { kind: Kind }>;
  }

  async databases(): Promise<ReadonlyArray<StoredDatabase>> {
    return (await this.ask({ kind: "databases" }, "databases")).databases;
  }

  async page(database: string, after: StoredPosition | null): Promise<StoredPage> {
    return (await this.ask({ kind: "page", database, after }, "page")).page;
  }

  async settings(): Promise<StoredSettings> {
    return (await this.ask({ kind: "settings" }, "settings")).settings;
  }

  async finish(layouts: BroughtLayouts): Promise<void> {
    await this.ask({ kind: "finished", layouts }, "noted");
  }
}

@injectable()
export class WindowLayoutMove implements ILayoutMove {
  state: LayoutMoveState = { kind: "idle" };
  private readonly listeners = new Set<() => void>();

  constructor(@inject(STORED_DATA) private readonly stored: IStoredData) {}

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  layoutsHere(): Promise<number> {
    return this.stored.layouts();
  }

  private show(state: LayoutMoveState): void {
    this.state = state;
    for (const listener of this.listeners) listener();
  }

  private readonly fail = (error: unknown): void => {
    this.show({ kind: "failed", message: messageOf(error) });
  };

  send(newAddress: string): void {
    if (this.state.kind === "moving") return;
    this.show({ kind: "moving", progress: null });
    const arrivals = new URL(ARRIVALS_SEARCH, newAddress);
    const opened = globalThis.open(arrivals.href);
    if (opened === null) {
      this.fail("Your browser blocked the new tab. Allow pop-ups for this page and try again.");
      return;
    }
    this.offerPorts(opened, arrivals.origin).catch(this.fail);
  }

  private async offerPorts(opened: Window, origin: string): Promise<void> {
    let offering: ReturnType<typeof setInterval> | undefined;
    const taken = new Promise<void>((resolve) => {
      offering = setInterval(() => {
        const { port1, port2 } = new MessageChannel();
        this.serve(port1, resolve);
        opened.postMessage(PORT, origin, [port2]);
      }, OFFER_INTERVAL_MS);
    });
    try {
      await answered(taken, "The new address didn't open. Check your connection and try again.");
    } finally {
      clearInterval(offering);
    }
  }

  private serve(port: MessagePort, taken: () => void): void {
    const endpoint = new RpcEndpoint<MoveReply, MoveRequest>(port, LAYOUT_MOVE_PROTOCOL);
    endpoint.listen((request, id) => {
      taken();
      this.answer(request).then(
        (reply) => endpoint.reply(id, reply),
        (error: unknown) => endpoint.reply(id, { kind: "failed", message: messageOf(error) }),
      );
    });
    port.start();
  }

  private async answer(request: MoveRequest): Promise<MoveReply> {
    switch (request.kind) {
      case "databases":
        return { kind: "databases", databases: await this.stored.databases() };
      case "page":
        return { kind: "page", page: await this.stored.page(request.database, request.after) };
      case "settings":
        return { kind: "settings", settings: await this.stored.settings() };
      case "finished":
        this.show({ kind: "moved", layouts: request.layouts });
        return { kind: "noted" };
      case "gaveUp":
        this.fail(request.message);
        return { kind: "noted" };
      default: {
        const unhandled: never = request;
        throw new Error(`unhandled request ${String(unhandled)}`);
      }
    }
  }

  receive(formerAddress: string): () => void {
    const { origin } = new URL(formerAddress);
    const listening = new AbortController();
    globalThis.addEventListener(
      "message",
      (event: MessageEvent<unknown>) => {
        const [port] = event.ports;
        if (event.origin !== origin || event.data !== PORT || port === undefined) return;
        if (this.state.kind !== "idle") return;
        this.show({ kind: "moving", progress: null });
        void this.bring(port);
      },
      { signal: listening.signal },
    );
    return () => listening.abort();
  }

  private async bring(port: MessagePort): Promise<void> {
    const endpoint = new RpcEndpoint<MoveRequest, MoveReply>(port, LAYOUT_MOVE_PROTOCOL);
    port.start();
    const former = new FormerAddressData(endpoint);
    try {
      const layouts = await this.stored.bringMissing(former, (progress) =>
        this.show({ kind: "moving", progress }),
      );
      this.show({ kind: "moved", layouts });
      await former.finish(layouts).catch(() => undefined);
    } catch (error) {
      endpoint.post({ kind: "gaveUp", message: messageOf(error) });
      this.fail(error);
    }
  }
}
