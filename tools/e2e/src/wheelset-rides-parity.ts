import { BrickCompiler } from "@brr/import/brick-compiler";
import {
  exactRationalFromDecimal,
  formatExactRational,
  parseExactDecimal,
  type ExactRationalText,
} from "@brr/math";
import { CompilerWheelsetRides, type RidesHead } from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual, parseArgs } from "node:util";
import * as v from "valibot";
import { libraryBakeBucket, libraryBakeIndex, servedRolling } from "./library-bake-rolling.ts";

const MISMATCHES_SHOWN = 20;

const NativeReply = v.object({ wheelsets: CompilerWheelsetRides.entries.wheelsets });
const GeometryRails = v.object({
  rails: v.array(
    v.object({
      part: v.string(),
      railHeads: v.array(v.object({ from: v.string(), to: v.string() })),
    }),
  ),
});

const CURVE_END_DENOMINATOR = "3849315274119504034253125";

const { values } = parseArgs({
  options: {
    bake: { type: "string", default: "../../.cache/library-bake" },
    wasm: {
      type: "string",
      default: "../../target/wasm32-wasip1/release/brick_compile_wasm.wasm",
    },
    native: { type: "string", default: "../../target/release/wheelset-rides" },
    geometry: { type: "string", default: "../../docs/verified-facts/geometry.json" },
  },
});

function rational(decimal: string): ExactRationalText {
  return formatExactRational(exactRationalFromDecimal(parseExactDecimal(decimal)));
}

function band(inner: ExactRationalText, outer: ExactRationalText): RidesHead["bands"][number] {
  return { inner, outer };
}

async function railHeads(): Promise<ReadonlyArray<RidesHead>> {
  const geometry = decodedOrThrow(
    decode(GeometryRails, JSON.parse(await readFile(values.geometry, "utf8"))),
    values.geometry,
  );
  return geometry.rails.map((rail) => {
    const outward = rail.railHeads.find((head) => !head.from.startsWith("-"));
    if (outward === undefined) throw new Error(`rail ${rail.part} has no +side head`);
    return { bands: [band(rational(outward.from), rational(outward.to))] };
  });
}

const RATIONAL_AND_GROOVED_HEADS: ReadonlyArray<RidesHead> = [
  {
    bands: [
      band(
        { numerator: "182362273440230033498750367", denominator: CURVE_END_DENOMINATOR },
        { numerator: "202092250080675151239940352", denominator: CURVE_END_DENOMINATOR },
      ),
    ],
  },
  {
    bands: [band(rational("50"), rational("53.1")), band(rational("46.9"), rational("48"))],
  },
];

function native(request: unknown, rails: boolean): unknown {
  const args = rails ? ["--rails", values.geometry] : [];
  const run = spawnSync(values.native, args, {
    input: JSON.stringify(request),
    encoding: "utf8",
    maxBuffer: 1 << 26,
  });
  if (run.status !== 0) throw new Error(`${values.native} ${args.join(" ")}: ${run.stderr}`);
  return decodedOrThrow(decode(NativeReply, JSON.parse(run.stdout)), values.native).wheelsets;
}

async function main(): Promise<void> {
  const index = await libraryBakeIndex(values.bake);
  const rails = await railHeads();
  const heads = [...rails, ...RATIONAL_AND_GROOVED_HEADS];
  const compiler = new BrickCompiler(new WebAssembly.Module(await readFile(values.wasm)));
  const mismatches: string[] = [];
  let parts = 0;
  let wheelsets = 0;
  let riding = 0;
  for (const bucketFile of index.buckets) {
    const bucket = await libraryBakeBucket(values.bake, bucketFile);
    for (const [id, part] of Object.entries(bucket.parts)) {
      const rolling = await servedRolling(join(values.bake, part.glb));
      const published = rolling?.wheelsets ?? [];
      if (rolling === undefined || published.length === 0) continue;
      parts += 1;
      wheelsets += published.length;
      const request = { surfaces: rolling.surfaces, heads };
      const fromWasm = compiler.wheelsetRides(rolling.surfaces, heads);
      const fromNative = native(request, false);
      const fromDecimalRails = native({ surfaces: rolling.surfaces, heads: [] }, true);
      const railContacts = fromWasm.map((ride) => ({
        wheelset: ride.wheelset,
        contacts: ride.contacts.slice(0, rails.length),
      }));
      if (!isDeepStrictEqual(fromWasm, fromNative))
        mismatches.push(`${id}: native and WASM differ`);
      if (!isDeepStrictEqual(railContacts, fromDecimalRails)) {
        mismatches.push(`${id}: the decimal rails and their rationals differ`);
      }
      if (
        !isDeepStrictEqual(
          fromWasm.map((ride) => ride.wheelset),
          published,
        )
      ) {
        mismatches.push(`${id}: rides measured other wheelsets than the part publishes`);
      }
      if (railContacts.some((ride) => ride.contacts.some((contact) => contact !== null))) {
        riding += 1;
      }
    }
  }
  process.stdout.write(
    `wheelset rides: ${parts} parts with ${wheelsets} wheelsets, ${riding} ride the measured rails; ` +
      `native and WASM, and decimal and rational rails, compared on ${heads.length} heads: ` +
      `${mismatches.length} mismatches\n`,
  );
  for (const mismatch of mismatches.slice(0, MISMATCHES_SHOWN))
    process.stdout.write(`  ${mismatch}\n`);
  if (parts === 0 || mismatches.length > 0) process.exitCode = 1;
}

await main();
