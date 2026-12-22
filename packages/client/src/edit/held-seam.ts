import {
  KernelSeam,
  type ConnectionSolver,
  type LatticePose,
  type ModelConnectors,
  type TrackEndFinder,
} from "@brr/domain";

export class HeldSeam {
  private readonly seam = new KernelSeam();

  constructor(
    private readonly solver: ConnectionSolver,
    private readonly trackEnds: TrackEndFinder,
  ) {}

  read(model: ModelConnectors, pose: LatticePose, except: number | null): KernelSeam {
    const { kernel, handle, keys } = this.solver.engine;
    const heldTrack = model.trackEndCount > 0;
    if (heldTrack) this.trackEnds.count(model, pose);
    return kernel.solverSeam(handle, keys.keyOf(model), pose, except, heldTrack, this.seam);
  }
}
