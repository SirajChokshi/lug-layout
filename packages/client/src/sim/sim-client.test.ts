import { SIM_PROTOCOL } from "@brr/rpc";
import type { SimLoad } from "@brr/sim";
import { expect, it, vi } from "vitest";
import { EngineModuleUnreachable, type IEngineModules } from "../engine/engine-modules.ts";
import { SimWorkerProxy, type SimWorkerPort } from "./sim-client.ts";

const LOAD = {} as SimLoad;
const LOADED = { layout: "loaded" };
const UNLOADED = /the train engine didn't download. Check your connection, then start Play again/u;
const ENGINE = { module: async () => null, digest: async () => null } satisfies IEngineModules;

class FakeWorker extends EventTarget {
  readonly requests: number[] = [];

  postMessage(message: { readonly id: number }): void {
    this.requests.push(message.id);
  }

  answer(): void {
    const data = {
      protocol: SIM_PROTOCOL.name,
      version: SIM_PROTOCOL.version,
      id: 1_000,
      replyTo: this.requests.at(-1) ?? 0,
      body: { kind: "loaded", loaded: LOADED },
    };
    this.dispatchEvent(new MessageEvent("message", { data }));
  }
}

function proxyOfFakes(engine: IEngineModules = ENGINE) {
  const workers: FakeWorker[] = [];
  const proxy = new SimWorkerProxy(() => {
    const worker = new FakeWorker();
    workers.push(worker);
    return worker as unknown as SimWorkerPort;
  }, engine);
  return { proxy, workers };
}

it("a load whose worker script fails is refused instead of hanging, and the next load starts a new worker", async () => {
  const { proxy, workers } = proxyOfFakes();
  const hung = proxy.load(LOAD);
  await vi.waitFor(() => expect(workers[0]?.requests).toHaveLength(1));
  workers[0]?.dispatchEvent(new Event("error"));
  await expect(hung).rejects.toThrow(UNLOADED);

  const next = proxy.load(LOAD);
  await vi.waitFor(() => expect(workers[1]?.requests).toHaveLength(1));
  workers[1]?.answer();
  await expect(next).resolves.toBe(LOADED);
});

it("an error from a worker that has answered keeps that worker", async () => {
  const { proxy, workers } = proxyOfFakes();
  const first = proxy.load(LOAD);
  await vi.waitFor(() => expect(workers[0]?.requests).toHaveLength(1));
  workers[0]?.answer();
  await first;
  workers[0]?.dispatchEvent(new Event("error"));
  const second = proxy.load(LOAD);
  await vi.waitFor(() => expect(workers[0]?.requests).toHaveLength(2));
  workers[0]?.answer();
  await second;
  expect(workers).toHaveLength(1);
});

it("an engine module that can't be fetched says what to do, not its address", async () => {
  const { proxy } = proxyOfFakes({
    ...ENGINE,
    module: () =>
      Promise.reject(
        new EngineModuleUnreachable("sim", "https://app.test/sim.wasm", "Failed to fetch"),
      ),
  });
  await expect(proxy.load(LOAD)).rejects.toThrow(UNLOADED);
});
