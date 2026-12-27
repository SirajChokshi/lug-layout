import type {
  ConnectorTable,
  KernelAuthoredVehicle,
  KernelCoupler,
  KernelModelFrame,
  KernelGuideway,
  KernelRiding,
  KernelWheel,
} from "@brr/domain";
import type { PartShapeAsset, PartVehicle } from "@brr/catalog";
import { railPartOf } from "../edit/rail-heads.ts";
import type { PlacedModel } from "../edit/placed-chunks.ts";
import type { PlayModel } from "../play/play-models.ts";
import { guidewayOf } from "./clearance-envelopes.ts";
import type { RailTrack } from "./rail-track.ts";
import type { CarriedTrain } from "./rail-yard.ts";

const NO_RAIL = 0xffffffff;
const INSTANCE_FLOATS = 12;
const EDGE_RAIL_FLOATS = 5;

export interface CarryingModel {
  readonly placed: PlacedModel;
  readonly model: PlayModel;
  readonly gear: ReadonlyArray<PartVehicle>;
  readonly tables: ReadonlyArray<ConnectorTable | null>;
  readonly parts: ReadonlyArray<PartShapeAsset>;
}

function wheelOf(
  carrying: CarryingModel,
  axle: ArrayLike<number>,
  vehicle: PartVehicle,
): KernelWheel | null {
  const wheelset = vehicle.wheelsets.find(
    (own) => own.centre[0] === axle[0] && own.centre[1] === axle[1] && own.centre[2] === axle[2],
  );
  if (!wheelset) return null;
  const partIndex = carrying.placed.placeable.partTransforms.partIndex[wheelset.instance] ?? -1;
  const rolling = carrying.parts[partIndex]?.rolling;
  if (!rolling?.wheelsets) return null;
  return {
    instance: carrying.model.model.partTransforms.subarray(
      wheelset.instance * INSTANCE_FLOATS,
      (wheelset.instance + 1) * INSTANCE_FLOATS,
    ),
    rows: rolling.surfaces.map(({ axis, at, from, to, radii }) => ({ axis, at, from, to, radii })),
    profiles: rolling.wheelsets.flatMap((profile) => [
      profile.axis,
      profile.at[0],
      profile.at[1],
      profile.centreHalves,
    ]),
  };
}

export interface CarriedRails {
  readonly trains: ReadonlyArray<CarriedTrain>;
  readonly offRails: ReadonlyArray<CarryingModel>;
  readonly unidentified: ReadonlyArray<CarryingModel>;
}

function couplerOf(carrying: CarryingModel, instance: number): KernelCoupler | null {
  const { partIndex } = carrying.placed.placeable.partTransforms;
  const matrices = carrying.model.model.partTransforms;
  const faces = carrying.tables[partIndex[instance] ?? -1];
  if (!faces) return null;
  return {
    instance: matrices.subarray(instance * INSTANCE_FLOATS, (instance + 1) * INSTANCE_FLOATS),
    faces,
  };
}

function authoredOf(
  carrying: CarryingModel,
  model: number,
  vehicle: PartVehicle,
  railOf: ReadonlyMap<string, number>,
): KernelAuthoredVehicle {
  const couplers = [vehicle.frontCoupler, vehicle.rearCoupler] as const;
  const staged = couplers.map((coupler) =>
    coupler ? couplerOf(carrying, coupler.instance) : null,
  );
  const joint = (side: 0 | 1): readonly [number, number, number] | null => {
    const guide = vehicle.guides[side];
    if (couplers[side] || !guide?.articulated) return null;
    return [guide.at[0] ?? 0, guide.at[1] ?? 0, guide.at[2] ?? 0];
  };
  const end = (side: 0 | 1) =>
    couplers[side]?.face ??
    (joint(side) === null ? [vehicle.ends[side], 0, 0] : vehicle.guides[side].at);
  const axles = [...vehicle.fixedAxles, ...vehicle.bogies.flatMap((bogie) => bogie.axles)];
  const stagedAxles = axles.length >= 2 ? axles : vehicle.guides.map((guide) => guide.at);
  const wheels = stagedAxles.map((axle) => wheelOf(carrying, axle, vehicle));
  return {
    model,
    origin: vehicle.origin,
    yaw: vehicle.yaw,
    axles: stagedAxles,
    front: end(0),
    rear: end(1),
    frontCoupler: staged[0] ?? null,
    rearCoupler: staged[1] ?? null,
    contacts: vehicle.railContacts.flatMap((contact) => {
      const rail = railOf.get(contact.railPart);
      return rail === undefined ? [] : [{ rail, top: contact.railTopY, spread: contact.spreadLdu }];
    }),
    frontJoint: joint(0),
    rearJoint: joint(1),
    wheels,
  };
}

export interface GuidewayRider {
  guidewayRiding(request: {
    readonly guideway: KernelGuideway;
    readonly rails: Uint32Array;
    readonly identified: Uint32Array;
    readonly edges: Float64Array;
    readonly chosen: Uint32Array;
    readonly models: ReadonlyArray<KernelModelFrame>;
    readonly vehicles: ReadonlyArray<KernelAuthoredVehicle>;
    readonly bands: ReadonlyArray<readonly [string, string] | null>;
  }): KernelRiding;
}

export function carriedTrains(
  kernel: GuidewayRider,
  rails: RailTrack,
  models: ReadonlyArray<CarryingModel>,
): CarriedRails {
  if (models.length === 0) {
    return { trains: [], offRails: [], unidentified: [] };
  }
  const { graph, play } = rails;
  rails.switchStates.set(rails.authoredSwitches());
  const railOf = new Map<string, number>();
  const edgeRails = new Uint32Array(graph.edgeCount).fill(NO_RAIL);
  const chosen = new Uint32Array(graph.edgeCount).fill(NO_RAIL);
  for (let edge = 0; edge < graph.edgeCount; edge++) {
    const placement = graph.edgePlacement[edge] ?? -1;
    const piece = placement < 0 ? undefined : play.pieces[play.layout.piece(placement)];
    const part = piece ? railPartOf(piece) : null;
    if (part !== null) {
      let id = railOf.get(part);
      if (id === undefined) {
        id = railOf.size;
        railOf.set(part, id);
      }
      edgeRails[edge] = id;
    }
    const next = rails.network.successor(edge);
    if (next >= 0 && next < graph.edgeCount) chosen[edge] = next;
  }
  const bands: (readonly [string, string] | null)[] = [];
  for (const [part, id] of railOf) {
    const head = play.railHeads.find((known) => known.railPart === part);
    bands[id] = head ? [head.inner, head.outer] : null;
  }
  const frames: KernelModelFrame[] = models.map(({ placed }) => ({
    x: placed.handle.x,
    z: placed.handle.z,
    yPlates: placed.handle.yPlates,
    rot: placed.handle.rot,
    shift: placed.placeable.frameShift,
  }));
  const owners: CarryingModel[] = [];
  const indexes: number[] = [];
  const vehicles: KernelAuthoredVehicle[] = [];
  models.forEach((carrying, model) => {
    carrying.gear.forEach((vehicle, index) => {
      owners.push(carrying);
      indexes.push(index);
      vehicles.push(authoredOf(carrying, model, vehicle, railOf));
    });
  });
  const identified = new Uint32Array(graph.edgeCount);
  const edges = new Float64Array(graph.edgeCount * EDGE_RAIL_FLOATS);
  for (let edge = 0; edge < graph.edgeCount; edge++) {
    const placement = graph.edgePlacement[edge] ?? -1;
    const piece = placement < 0 ? undefined : play.pieces[play.layout.piece(placement)];
    const route = piece?.routes[graph.edgeRoute[edge] ?? 0];
    const underside = piece?.undersideLdu;
    if (!piece || !route || underside === undefined) continue;
    const backward = edge % 2 === 1;
    const from = play.layout.endYPlates(placement, backward ? route.to : route.from);
    const to = play.layout.endYPlates(placement, backward ? route.from : route.to);
    const rise = piece.riseLdu ?? 0;
    if (piece.railTopY === undefined || edgeRails[edge] === NO_RAIL) {
      edges.set([0, underside, from, to, rise], edge * EDGE_RAIL_FLOATS);
      continue;
    }
    identified[edge] = 1;
    edges.set([Number(piece.railTopY), underside, from, to, rise], edge * EDGE_RAIL_FLOATS);
  }
  const riding = kernel.guidewayRiding({
    guideway: guidewayOf(rails),
    rails: edgeRails,
    identified,
    edges,
    chosen,
    models: frames,
    vehicles,
    bands,
  });
  const trains = riding.trains.flatMap((train) => {
    const members = train.links.map((link) => {
      const owner = owners[link.vehicle];
      if (!owner) throw new Error("a riding vehicle names no model");
      return {
        model: owner.model,
        reversed: link.reversed,
        only: [indexes[link.vehicle] ?? 0],
        inside: owner.placed,
      };
    });
    const lead = train.links[0] ? owners[train.links[0].vehicle] : undefined;
    return lead && members.length > 0
      ? [
          {
            carriedBy: lead.placed,
            members,
            head: { edge: train.edge, offsetLdu: train.offsetLdu },
            legs: train.legs,
          },
        ]
      : [];
  });
  const offRails = riding.offRails.flatMap((vehicle) => {
    const owner = owners[vehicle];
    return owner ? [owner] : [];
  });
  const unidentified = riding.unidentified.flatMap((vehicle) => {
    const owner = owners[vehicle];
    return owner ? [owner] : [];
  });
  return { trains, offRails, unidentified };
}
