import { describe, expect, it } from "vitest";
import {
  FrameVariants,
  type FrameRefusal,
  type FrameVariantHost,
  type FrameVariantLookup,
  type FrameVariantOutcome,
} from "./frame-variants.ts";

const PIN = "import:pin";
const SEAT = Int32Array.of(0, -32, 0);
const OTHER_SEAT = Int32Array.of(160, -32, 0);
const POINTER_MOVES = 5;

class RecordingHost implements FrameVariantHost {
  readonly builds: Array<readonly [string, ReadonlyArray<number>]> = [];
  readonly held: Array<readonly [string, string]> = [];
  readonly refusals: string[] = [];
  whenRefused: () => void = () => undefined;

  constructor(private readonly answer: (offset: ReadonlyArray<number>) => FrameVariantOutcome) {}

  async build(source: string, offset: Int32Array): Promise<FrameVariantOutcome> {
    const asked = [...offset];
    this.builds.push([source, asked]);
    return this.answer(asked);
  }

  built(variant: string, forHeld: string): void {
    this.held.push([variant, forHeld]);
  }

  refused({ source, offsetSixteenths, reason }: FrameRefusal): void {
    this.refusals.push(`${source} ${[...offsetSixteenths].join(",")}: ${reason}`);
    this.whenRefused();
  }
}

function settled(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function follow(variants: FrameVariants, held: string, residual: Int32Array): string | null {
  let found: FrameVariantLookup | null = null;
  for (let move = 0; move < POINTER_MOVES; move++) {
    variants.startAim();
    found = variants.variantFor(held, residual);
  }
  return found?.kind === "variant" ? found.item : null;
}

function followOffEverySeat(variants: FrameVariants): void {
  for (let move = 0; move < POINTER_MOVES; move++) variants.startAim();
}

describe("frame variants", () => {
  it.each([
    { refusal: "refused", answer: (): FrameVariantOutcome => ({ kind: "refused", reason: "no" }) },
    {
      refusal: "thrown",
      answer: (): FrameVariantOutcome => {
        throw new Error("no");
      },
    },
  ])(
    "asks for a $refusal variant once however often the pointer follows that seat, reports it once, and asks again only for another seat",
    async ({ answer }) => {
      const host = new RecordingHost(answer);
      const variants = new FrameVariants(host);

      expect(follow(variants, PIN, SEAT)).toBeNull();
      await settled();
      expect(follow(variants, PIN, SEAT)).toBeNull();
      expect(follow(variants, PIN, OTHER_SEAT)).toBeNull();
      await settled();
      expect(follow(variants, PIN, OTHER_SEAT)).toBeNull();

      expect({ builds: host.builds, refusals: host.refusals, held: host.held }).toEqual({
        builds: [
          [PIN, [...SEAT]],
          [PIN, [...OTHER_SEAT]],
        ],
        refusals: [`${PIN} ${[...SEAT].join(",")}: no`, `${PIN} ${[...OTHER_SEAT].join(",")}: no`],
        held: [],
      });
    },
  );

  it("asks again for a variant the part library didn't answer for once the part comes back to that seat, from open table or from another seat: not while it stays there, nor for a click that waited for it and is replayed there as the refusal lands", async () => {
    let answers = false;
    const host = new RecordingHost((offset) =>
      answers
        ? { kind: "added", item: `variant:${offset.join(",")}` }
        : { kind: "refused", reason: "no answer", retry: "network" },
    );
    const variants = new FrameVariants(host);
    const asked = () => host.builds.filter(([, offset]) => offset.join() === SEAT.join()).length;
    host.whenRefused = () => {
      host.whenRefused = () => undefined;
      follow(variants, PIN, SEAT);
      followOffEverySeat(variants);
    };

    expect(follow(variants, PIN, SEAT)).toBeNull();
    followOffEverySeat(variants);
    await settled();
    const clickReplayed = asked();
    expect(follow(variants, PIN, SEAT)).toBeNull();
    await settled();
    expect(follow(variants, PIN, SEAT)).toBeNull();
    const backFromOpenTableAndStayed = asked();
    expect(follow(variants, PIN, OTHER_SEAT)).toBeNull();
    await settled();
    answers = true;
    expect(follow(variants, PIN, SEAT)).toBeNull();
    await settled();

    expect({
      held: follow(variants, PIN, SEAT),
      clickReplayed,
      backFromOpenTableAndStayed,
      asked: asked(),
    }).toEqual({
      held: "variant:0,-32,0",
      clickReplayed: 1,
      backFromOpenTableAndStayed: 2,
      asked: 3,
    });
  });

  it("builds every variant from the original file, so a seat found from a variant adds its offset to the variant's on the lattice", async () => {
    const host = new RecordingHost((offset) => ({
      kind: "added",
      item: `variant:${offset.join(",")}`,
    }));
    const variants = new FrameVariants(host);

    expect(follow(variants, PIN, SEAT)).toBeNull();
    await settled();
    const first = follow(variants, PIN, SEAT);
    expect(follow(variants, first ?? "", Int32Array.of(160, 32, 0))).toBeNull();
    await settled();

    expect({ first, builds: host.builds, held: host.held }).toEqual({
      first: "variant:0,-32,0",
      builds: [
        [PIN, [0, -32, 0]],
        [PIN, [160, 0, 0]],
      ],
      held: [
        ["variant:0,-32,0", PIN],
        ["variant:160,0,0", "variant:0,-32,0"],
      ],
    });
  });
});
