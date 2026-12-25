import { serveRunFramesInTests } from "../edit/run-frame-judge.test-support.ts";
import { afterEach } from "vitest";
import {
  checkOutsidePartDeclarations,
  OUTSIDE_PART_CHECK_TIMEOUT_MS,
} from "./in-thread-importer.test-support.ts";

afterEach(checkOutsidePartDeclarations, OUTSIDE_PART_CHECK_TIMEOUT_MS);
serveRunFramesInTests();
