import { serveRunFramesInTests } from "../edit/run-frame-judge.test-support.ts";
import { afterEach } from "vitest";
import {
  checkOutsidePartDeclarations,
  settleBackgroundPierImports,
} from "./in-thread-importer.test-support.ts";

afterEach(async () => {
  await settleBackgroundPierImports();
  checkOutsidePartDeclarations();
});
serveRunFramesInTests();
