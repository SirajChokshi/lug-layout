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
  readonly offered: ReadonlyArray<ReadonlyArray<KernelTrainRoute>>;

  constructor(
    private readonly kernel: LayoutKernel,
    private readonly handle: number,
    trains: number,
    fronts: ArrayLike<number>,
  ) {
    this.chosen = new Int32Array(trains).fill(MANUAL_ROUTE);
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
  ): TrainRoutes {
    const handle = kernel.routesNew(
      {
        successorStart: topology.successorStart,
        successors: topology.successors,
        edgePlacement: topology.edgePlacement,
        edgeLengthLdu: track.edgeLength,
      },
      trains,
    );
    return new TrainRoutes(kernel, handle, trains, fronts);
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
    this.kernel.routesDispatch(this.handle, fronts, this.chosen);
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
