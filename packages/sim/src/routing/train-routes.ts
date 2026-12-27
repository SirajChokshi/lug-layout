import {
  type KernelTrainRoute,
  type LayoutKernel,
  ROUTE_FOLLOW_OFF,
  type SimTrack,
} from "@brr/domain";
import type { BlockTopology } from "../blocks/block-map.ts";

export const MANUAL_ROUTE = -1;

export class TrainRoutes {
  private readonly chosen: Int32Array;
  readonly offered: ReadonlyArray<KernelTrainRoute>[];

  constructor(
    private readonly kernel: LayoutKernel,
    private readonly handle: number,
    trains: number,
    fronts: ArrayLike<number>,
    capacity: number = trains,
  ) {
    this.chosen = new Int32Array(capacity).fill(MANUAL_ROUTE);
    const offered: KernelTrainRoute[][] = [];
    for (let t = 0; t < trains; t++) offered.push(kernel.routesFind(handle, t, fronts[t] ?? 0));
    this.offered = offered;
  }

  static open(
    kernel: LayoutKernel,
    topology: BlockTopology,
    track: SimTrack,
    trains: number,
    fronts: ArrayLike<number>,
    capacity: number = trains,
  ): TrainRoutes {
    const handle = kernel.routesNew(
      {
        successorStart: topology.successorStart,
        successors: topology.successors,
        edgePlacement: topology.edgePlacement,
        edgeLengthLdu: track.edgeLength,
      },
      Math.max(trains, capacity),
    );
    return new TrainRoutes(kernel, handle, trains, fronts, Math.max(trains, capacity));
  }

  regroup(changed: ReadonlyArray<number>, fronts: ReadonlyArray<number>): void {
    changed.forEach((train, k) => {
      const front = fronts[k] ?? -1;
      if (train >= this.chosen.length) return;
      this.chosen[train] = MANUAL_ROUTE;
      if (front < 0) {
        this.kernel.routesAssign(this.handle, train, MANUAL_ROUTE, 0);
        this.offered[train] = [];
      } else {
        this.offered[train] = this.kernel.routesFind(this.handle, train, front);
      }
    });
  }

  route(train: number): number {
    return this.chosen[train] ?? MANUAL_ROUTE;
  }

  assign(train: number, route: number, front: number): boolean {
    if (!this.kernel.routesAssign(this.handle, train, route, front)) return false;
    this.chosen[train] = route;
    return true;
  }

  dispatch(fronts: ArrayLike<number>): void {
    const all = new Int32Array(this.chosen.length).fill(-1);
    for (let t = 0; t < fronts.length && t < all.length; t++) all[t] = fronts[t] ?? -1;
    this.kernel.routesDispatch(this.handle, all, this.chosen);
  }

  follow(train: number, edge: number): number {
    return this.kernel.routesFollow(this.handle, train, edge);
  }

  motion(train: number, front: number, offsetLdu: number, stopped: boolean): number {
    return this.kernel.routesMotion(this.handle, train, front, offsetLdu, stopped);
  }

  turned(train: number, front: number): boolean {
    this.kernel.routesTurned(this.handle, train, front);
    if (this.follow(train, front) !== ROUTE_FOLLOW_OFF) return true;
    const offered = this.offered[train] ?? [];
    for (let route = 0; route < offered.length; route++) {
      if (offered[route]?.edges.includes(front) && this.assign(train, route, front)) return true;
    }
    this.assign(train, MANUAL_ROUTE, front);
    return false;
  }
}
