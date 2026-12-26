import { VEHICLE_POSE_FLOATS } from "@brr/domain";
import { describe, expect, it } from "vitest";
import { POSE_FRONT_PIVOT, POSE_REAR_PIVOT, rayMeetsVehicle } from "./vehicle-pick.ts";

const BODY_LIFT = VEHICLE_POSE_FLOATS - 6;
const EXTENT = { lengthLdu: 600, halfWidthLdu: 70, heightLdu: 200, railTopY: 10 };
const HEADING = Math.PI / 8;

function standing(liftLdu: number): Float64Array {
  const poses = new Float64Array(VEHICLE_POSE_FLOATS);
  poses[2] = HEADING;
  poses[POSE_FRONT_PIVOT] = 200 * Math.cos(HEADING);
  poses[POSE_FRONT_PIVOT + 1] = 200 * Math.sin(HEADING);
  poses[POSE_REAR_PIVOT] = -200 * Math.cos(HEADING);
  poses[POSE_REAR_PIVOT + 1] = -200 * Math.sin(HEADING);
  poses[BODY_LIFT] = liftLdu;
  return poses;
}

function rayTo(x: number, y: number, z: number): Float64Array {
  const from = [0, 3000, 3000] as const;
  const length = Math.hypot(x - from[0], y - from[1], z - from[2]);
  return Float64Array.of(
    ...from,
    (x - from[0]) / length,
    (y - from[1]) / length,
    (z - from[2]) / length,
  );
}

function meets(liftLdu: number, ray: Float64Array): boolean {
  return rayMeetsVehicle(ray, standing(liftLdu), 0, EXTENT) < Number.POSITIVE_INFINITY;
}

describe("clicking a vehicle", () => {
  it("takes a click on its roof and refuses one on the table where it would stand unraised", () => {
    const lift = 800;
    expect(meets(lift, rayTo(0, EXTENT.railTopY + lift + EXTENT.heightLdu, 0))).toBe(true);
    expect(meets(lift, rayTo(0, EXTENT.railTopY, 0))).toBe(false);
  });

  it("takes a click near its end along its own heading, and refuses one as far off to its side", () => {
    const end = 280;
    const roof = EXTENT.railTopY + EXTENT.heightLdu;
    expect(meets(0, rayTo(end * Math.cos(HEADING), roof, end * Math.sin(HEADING)))).toBe(true);
    expect(meets(0, rayTo(end * Math.cos(HEADING), roof, -end * Math.sin(HEADING)))).toBe(false);
  });

  it("is nearer to a raised vehicle than to one below it on the same ray", () => {
    const down = Float64Array.of(0, 3000, 0, 0, -1, 0);
    expect(rayMeetsVehicle(down, standing(800), 0, EXTENT)).toBeLessThan(
      rayMeetsVehicle(down, standing(0), 0, EXTENT),
    );
  });
});
