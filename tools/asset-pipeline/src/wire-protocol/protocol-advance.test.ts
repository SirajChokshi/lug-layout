import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as v from "valibot";
import { describe, expect, it } from "vitest";
import { protocolAdvanceProblem, wirePin, type WirePin } from "./protocol-advance.ts";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const committed = wirePin((path) => readFileSync(join(repoRoot, path), "utf8"), "working tree");
if (committed === null) throw new Error("the working tree has no compiler wire corpus");
const NEW_FIELD = "bake baked reply.header.vehicles[].guides: array";
const SHIPPED_TARGET = "wasm32-unknown-unknown";
const NEW_EXPORT = { kind: "func", name: "brr_reset", params: [], results: [] };
const PinnedModule = v.looseObject({ exports: v.array(v.unknown()) });

function withExport(pin: WirePin, target: string): WirePin {
  const module = v.parse(PinnedModule, pin.modules[target]);
  return {
    ...pin,
    modules: { ...pin.modules, [target]: { ...module, exports: [...module.exports, NEW_EXPORT] } },
  };
}

function withoutTargetsBut(pin: WirePin, kept: string): WirePin {
  return { ...pin, modules: { [kept]: pin.modules[kept] } };
}

describe("a wire change at the base's protocol number", () => {
  it("is refused for an added field, which names the next number", () => {
    const problem = protocolAdvanceProblem(committed, {
      ...committed,
      fields: [...committed.fields, NEW_FIELD],
    });
    expect(problem).toContain(NEW_FIELD);
    expect(problem).toContain(`to ${committed.version + 1}`);
  });

  it("is refused for a removed field", () => {
    const [dropped = ""] = committed.fields;
    const problem = protocolAdvanceProblem(committed, {
      ...committed,
      fields: committed.fields.slice(1),
    });
    expect(problem).toContain(`removes ${dropped}`);
  });

  it("is refused for a changed host interface of a target both pin", () => {
    expect(protocolAdvanceProblem(committed, withExport(committed, SHIPPED_TARGET))).toContain(
      `changes the ${SHIPPED_TARGET} host interface`,
    );
  });
});

describe("the protocol number", () => {
  it("accepts the same wire at the same number", () => {
    expect(protocolAdvanceProblem(committed, committed)).toBeNull();
  });

  it("accepts a target the head stops pinning, whose interface the base alone describes", () => {
    expect(
      protocolAdvanceProblem(committed, withoutTargetsBut(committed, SHIPPED_TARGET)),
    ).toBeNull();
  });

  it("accepts any wire change once the number goes up", () => {
    expect(
      protocolAdvanceProblem(committed, {
        ...withExport(committed, SHIPPED_TARGET),
        version: committed.version + 1,
        fields: [...committed.fields, NEW_FIELD],
      }),
    ).toBeNull();
  });

  it("is refused when it goes down, even with the same wire", () => {
    expect(
      protocolAdvanceProblem(committed, { ...committed, version: committed.version - 1 }),
    ).toContain(`goes back from ${committed.version} to ${committed.version - 1}`);
  });
});
