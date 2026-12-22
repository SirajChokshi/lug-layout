import { expect, it } from "vitest";
import { WEBGL_START_ATTEMPTS, startRetryingRefusedContexts } from "./webgl-start.ts";

const REFUSAL = "Could not create a WebGL context, ErrorMessage = BindToCurrentSequence failed: .";
const NULL_CONTEXT = "Cannot read properties of null (reading 'getSupportedExtensions')";

class FakeRenderer {
  constructor(
    private readonly canvas: EventTarget,
    private readonly refused: boolean,
  ) {}

  async init(): Promise<void> {
    if (!this.refused) return;
    this.canvas.dispatchEvent(
      Object.assign(new Event("webglcontextcreationerror"), { statusMessage: REFUSAL }),
    );
    throw new TypeError(NULL_CONTEXT);
  }
}

function refusingFirst(refusals: number) {
  const canvas = new EventTarget();
  const created: FakeRenderer[] = [];
  const create = (): FakeRenderer => {
    const renderer = new FakeRenderer(canvas, created.length < refusals);
    created.push(renderer);
    return renderer;
  };
  return { canvas, created, create };
}

it("a WebGL2 context refused twice and then allowed starts the renderer on the third try", async () => {
  const { canvas, created, create } = refusingFirst(2);

  const started = await startRetryingRefusedContexts(canvas, create);

  expect({ attempts: created.length, startedIsLast: started === created.at(-1) }).toEqual({
    attempts: 3,
    startedIsLast: true,
  });
});

it("a WebGL2 context refused past the bound fails with the refusal, not a hang", async () => {
  const { canvas, created, create } = refusingFirst(Number.POSITIVE_INFINITY);

  const failure = await startRetryingRefusedContexts(canvas, create).then(
    () => "started",
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );

  expect({ attempts: created.length, failure }).toEqual({
    attempts: WEBGL_START_ATTEMPTS,
    failure: `WebGL2 refused a context ${WEBGL_START_ATTEMPTS} times: ${REFUSAL}`,
  });
});

it("a start that fails without a refused context isn't retried", async () => {
  const canvas = new EventTarget();
  let attempts = 0;
  const create = () => {
    attempts++;
    return {
      init: async () => {
        throw new Error("three couldn't compile its shaders");
      },
    };
  };

  await expect(startRetryingRefusedContexts(canvas, create)).rejects.toThrow(
    "three couldn't compile its shaders",
  );
  expect(attempts).toBe(1);
});
