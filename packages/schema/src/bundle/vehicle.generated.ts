import * as v from "valibot";

const Count = v.pipe(v.number(), v.integer(), v.minValue(0));
const Finite = v.pipe(v.number(), v.finite());

export const ModelBogie = v.object({
  axles: v.array(v.tuple([Finite, Finite, Finite])),
  instances: v.array(Count),
  pivot: v.tuple([Finite, Finite, Finite]),
});
export type ModelBogie = v.InferOutput<typeof ModelBogie>;

export const ModelCoupler = v.object({
  bogie: v.nullable(Count),
  face: v.tuple([Finite, Finite, Finite]),
  instance: Count,
  obsoleteSources: v.array(v.string()),
});
export type ModelCoupler = v.InferOutput<typeof ModelCoupler>;

export const ModelGuide = v.object({
  articulated: v.boolean(),
  at: v.tuple([Finite, Finite, Finite]),
  bogie: v.nullable(Count),
});
export type ModelGuide = v.InferOutput<typeof ModelGuide>;

export const ModelRailContact = v.object({
  railPart: v.string(),
  railTopY: Finite,
  spreadLdu: Finite,
});
export type ModelRailContact = v.InferOutput<typeof ModelRailContact>;

export const ModelWheelset = v.object({
  centre: v.tuple([Finite, Finite, Finite]),
  instance: Count,
});
export type ModelWheelset = v.InferOutput<typeof ModelWheelset>;

export const ModelVehicle = v.object({
  body: v.array(Count),
  bogies: v.array(ModelBogie),
  ends: v.tuple([Finite, Finite]),
  fixedAxles: v.array(v.tuple([Finite, Finite, Finite])),
  frontCoupler: v.nullable(ModelCoupler),
  guides: v.tuple([ModelGuide, ModelGuide]),
  origin: v.tuple([Finite, Finite]),
  railContacts: v.array(ModelRailContact),
  rearCoupler: v.nullable(ModelCoupler),
  wheelsets: v.array(ModelWheelset),
  yaw: Finite,
});
export type ModelVehicle = v.InferOutput<typeof ModelVehicle>;

export const CompilerBogie = v.strictObject({
  axles: v.array(v.tuple([Finite, Finite, Finite])),
  instances: v.tuple([Count, Count]),
  pivot: v.tuple([Finite, Finite, Finite]),
});
export type CompilerBogie = v.InferOutput<typeof CompilerBogie>;

export const CompilerCoupler = v.strictObject({
  bogie: v.nullable(Count),
  face: v.tuple([Finite, Finite, Finite]),
  instance: Count,
  obsoleteSources: v.array(v.string()),
});
export type CompilerCoupler = v.InferOutput<typeof CompilerCoupler>;

export const CompilerGuide = v.strictObject({
  articulated: v.boolean(),
  at: v.tuple([Finite, Finite, Finite]),
  bogie: v.nullable(Count),
});
export type CompilerGuide = v.InferOutput<typeof CompilerGuide>;

export const CompilerRailContact = v.strictObject({
  railPart: v.string(),
  railTopY: Finite,
  spreadLdu: Finite,
});
export type CompilerRailContact = v.InferOutput<typeof CompilerRailContact>;

export const CompilerWheelset = v.strictObject({
  centre: v.tuple([Finite, Finite, Finite]),
  instance: Count,
});
export type CompilerWheelset = v.InferOutput<typeof CompilerWheelset>;

export const CompilerVehicle = v.strictObject({
  body: v.tuple([Count, Count]),
  bogies: v.array(CompilerBogie),
  ends: v.tuple([Finite, Finite]),
  fixedAxles: v.array(v.tuple([Finite, Finite, Finite])),
  frontCoupler: v.nullable(CompilerCoupler),
  guides: v.tuple([CompilerGuide, CompilerGuide]),
  origin: v.tuple([Finite, Finite]),
  railContacts: v.array(CompilerRailContact),
  rearCoupler: v.nullable(CompilerCoupler),
  wheelsets: v.array(CompilerWheelset),
  yaw: Finite,
});
export type CompilerVehicle = v.InferOutput<typeof CompilerVehicle>;
