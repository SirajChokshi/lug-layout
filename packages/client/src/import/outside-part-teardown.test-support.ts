import { afterEach } from "vitest";
import { checkOutsidePartDeclarations } from "./in-thread-importer.test-support.ts";

afterEach(checkOutsidePartDeclarations);
