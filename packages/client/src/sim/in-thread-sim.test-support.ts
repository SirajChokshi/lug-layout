import { LAYOUT_IMPORTS, LayoutKernel, layoutExportsFrom } from "@brr/domain";
import {
  createSimSession,
  loadSession,
  type LoadedSession,
  type SimCommand,
  type SimRegroupCommand,
  type SimRegrouped,
  type SimFrameLayout,
  type SimFrameMessage,
  type SimLoad,
  type SimLoaded,
} from "@brr/sim";
import type { ISimClient } from "./sim-client.ts";

export class InThreadSim implements ISimClient {
  private current: LoadedSession | null = null;
  private frame: SimFrameMessage | null = null;
  private stopped: ((error: Error) => void) | null = null;

  async load(load: SimLoad): Promise<SimLoaded> {
    const layout = load.layout;
    const kernel =
      layout instanceof WebAssembly.Module
        ? new LayoutKernel(
            layoutExportsFrom(new WebAssembly.Instance(layout, LAYOUT_IMPORTS).exports),
          )
        : undefined;
    this.current = loadSession(createSimSession, load, kernel);
    this.publish();
    return this.current.loaded;
  }

  run(): void {}

  async command(command: SimCommand): Promise<boolean> {
    const accepted = this.session().apply(command);
    this.publish();
    return accepted;
  }

  async regroup(command: SimRegroupCommand): Promise<SimRegrouped | null> {
    const session = this.session();
    const accepted = session.apply(command);
    this.publish();
    if (!accepted) return null;
    return {
      layout: session.layout,
      vehicleOrder: session.simulation.vehicleOrder(),
      routes: session.simulation.routes?.offered ?? [],
    };
  }

  latestFrame(): SimFrameMessage | null {
    return this.frame;
  }

  frameLayout(): SimFrameLayout {
    return this.session().layout;
  }

  onStopped(listener: (error: Error) => void): void {
    this.stopped = listener;
  }

  abandon(): void {
    this.stop("the train engine was abandoned");
  }

  stop(message: string): void {
    this.stopped?.(new Error(message));
  }

  advance(ticks: number): void {
    const simulation = this.session().simulation;
    for (let tick = 0; tick < ticks; tick++) simulation.step();
    this.publish();
  }

  private session(): LoadedSession["session"] {
    if (!this.current) throw new Error("no scenario is loaded");
    return this.current.session;
  }

  private publish(): void {
    const session = this.session();
    const data = new Float64Array(session.layout.floats);
    session.writeFrame(data);
    this.frame = { tick: session.simulation.tick, stateHash: session.simulation.stateHash(), data };
  }
}
