import { serveRunFramesInTests } from "../edit/run-frame-judge.test-support.ts";
import { afterEach } from "vitest";
import { checkOutsidePartDeclarations } from "./in-thread-importer.test-support.ts";

afterEach(checkOutsidePartDeclarations);
serveRunFramesInTests();
