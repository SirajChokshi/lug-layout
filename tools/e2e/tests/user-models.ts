import { fileURLToPath } from "node:url";
import { userFile } from "./catalog-track-file.ts";

export const MY_WAGONS = fileURLToPath(
  new URL("../../../packages/import/test-data/my-container-and-tank-wagons.ldr", import.meta.url),
);

export const SIGNAL_BOX_FILE = "my-signal-box.ldr";

export const SIGNAL_BOX = userFile(SIGNAL_BOX_FILE, [
  "1 4 -20 0 -40 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 4 -20 0 40 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 4 -20 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 72 -20 -32 0 1 0 0 0 1 0 0 0 1 3035.dat",
]);

export const FLAT_ROOFED_SIGNAL_BOX = [
  `0 ${SIGNAL_BOX_FILE}, a user's own model of official parts`,
  `0 Name: ${SIGNAL_BOX_FILE}`,
  "0 Author: lug-layout e2e",
  "1 72 0 0 0 1 0 0 0 1 0 0 0 1 3031.dat",
  "1 4 -20 -24 0 0 0 1 0 1 0 -1 0 0 3001.dat",
  "1 4 20 -24 0 0 0 1 0 1 0 -1 0 0 3001.dat",
  "1 15 0 -32 0 1 0 0 0 1 0 0 0 1 3031.dat",
  "",
].join("\n");
