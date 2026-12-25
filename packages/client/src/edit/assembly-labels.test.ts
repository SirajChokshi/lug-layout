import { ModelAssembly } from "@brr/domain";
import { expect, it } from "vitest";
import { pastBase, pieceBox, pieceSubmodel, standsApart } from "./assembly-labels.ts";

const LOOSE = -1;
const BASEPLATE = [0, 0, 0, 640, 8, 640];
const WALL = [0, 8, 0, 20, 80, 640];
const EDGE_BRICK = [620, 8, 300, 660, 32, 340];
const TRUCK_CAB = [700, 8, 100, 780, 60, 180];
const TRUCK_BED = [780, 8, 100, 900, 40, 180];
const GARAGE = ModelAssembly.of({
  name: "garage.mpd",
  instanceCount: 5,
  submodels: {
    count: 1,
    parent: [LOOSE],
    ofPart: [LOOSE, LOOSE, LOOSE, 0, 0],
    names: ["tow truck.ldr"],
  },
  vehicles: [],
});
const GARAGE_BOXES = [...BASEPLATE, ...WALL, ...EDGE_BRICK, ...TRUCK_CAB, ...TRUCK_BED];
const [PLATE, IN_WALL, AT_EDGE, CAB, BED] = [0, 1, 2, 3, 4];

const ROW = ModelAssembly.whole("Wall", 3);
const ROW_BOXES = [0, 0, 0, 80, 24, 40, 80, 0, 0, 160, 24, 40, 160, 0, 0, 240, 24, 40];
const PAIR = ModelAssembly.whole("Two posts", 2);
const PAIR_BOXES = [0, 0, 0, 40, 24, 40, 200, 0, 0, 240, 24, 40];
const NO_PART = -1;

it("finds the piece of a model that holds a part: its sub-model, or the loose part alone", () => {
  expect({
    truck: pieceSubmodel(GARAGE, BED, "Garage"),
    wall: pieceSubmodel(GARAGE, IN_WALL, "Garage"),
    noPart: pieceSubmodel(GARAGE, NO_PART, "Garage"),
    truckBox: pieceBox(GARAGE, BED, Float64Array.from(GARAGE_BOXES)),
    wallBox: pieceBox(GARAGE, IN_WALL, Float64Array.from(GARAGE_BOXES)),
  }).toEqual({
    truck: "Tow truck",
    wall: null,
    noPart: null,
    truckBox: { minX: 700, minY: 8, minZ: 100, maxX: 900, maxY: 60, maxZ: 180 },
    wallBox: { minX: 0, minY: 8, minZ: 0, maxX: 20, maxY: 80, maxZ: 640 },
  });
});

it("a piece stands apart only with a clear gap to the rest of its model and a smaller footprint than the rest", () => {
  expect({
    truckBesideTheGarage: standsApart(GARAGE, CAB, GARAGE_BOXES),
    wallOnThePlate: standsApart(GARAGE, IN_WALL, GARAGE_BOXES),
    brickOverThePlateEdge: standsApart(GARAGE, AT_EDGE, GARAGE_BOXES),
    plateUnderTheGarage: standsApart(GARAGE, PLATE, GARAGE_BOXES),
    endBrickOfARow: standsApart(ROW, 2, ROW_BOXES),
    oneOfTwoEqualPosts: standsApart(PAIR, 0, PAIR_BOXES),
    onlyBrick: standsApart(ModelAssembly.whole("Brick", 1), 0, [0, 0, 0, 40, 24, 40]),
    noPart: standsApart(GARAGE, NO_PART, GARAGE_BOXES),
  }).toEqual({
    truckBesideTheGarage: true,
    wallOnThePlate: false,
    brickOverThePlateEdge: false,
    plateUnderTheGarage: false,
    endBrickOfARow: false,
    oneOfTwoEqualPosts: false,
    onlyBrick: false,
    noPart: false,
  });
});

it("a hit is past the base only where one part covers over half of what stands on or against it, the hit is outside that part, and the piece hit isn't the base's own", () => {
  const withoutTruck = ModelAssembly.whole("Garage", 3);
  const boxes = [...BASEPLATE, ...WALL, ...EDGE_BRICK];
  expect({
    edgeBrickPastThePlate: pastBase(withoutTruck, AT_EDGE, boxes, 650, 320),
    edgeBrickOverThePlate: pastBase(withoutTruck, AT_EDGE, boxes, 630, 320),
    wallOverThePlate: pastBase(withoutTruck, IN_WALL, boxes, 10, 320),
    plateItself: pastBase(withoutTruck, PLATE, boxes, 650, 320),
    edgeBrickWithATruckFarOff: pastBase(GARAGE, AT_EDGE, GARAGE_BOXES, 650, 320),
    endBrickOfARow: pastBase(ROW, 2, ROW_BOXES, 200, 20),
    noPart: pastBase(withoutTruck, NO_PART, boxes, 650, 320),
  }).toEqual({
    edgeBrickPastThePlate: true,
    edgeBrickOverThePlate: false,
    wallOverThePlate: false,
    plateItself: false,
    edgeBrickWithATruckFarOff: true,
    endBrickOfARow: false,
    noPart: false,
  });
});
