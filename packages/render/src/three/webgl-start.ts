export const WEBGL_START_ATTEMPTS = 5;
export const WEBGL_START_RETRY_MS = 250;

interface Startable {
  init(): Promise<unknown>;
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function startRetryingRefusedContexts<T extends Startable>(
  canvas: EventTarget,
  create: () => T,
): Promise<T> {
  const seen: { refusal: string | null } = { refusal: null };
  const onRefused = (event: Event): void => {
    seen.refusal = "statusMessage" in event ? String(event.statusMessage) : "";
  };
  canvas.addEventListener("webglcontextcreationerror", onRefused);
  try {
    for (let attempt = 1; ; attempt++) {
      seen.refusal = null;
      const started = create();
      try {
        await started.init();
        return started;
      } catch (error) {
        if (seen.refusal === null) throw error;
        if (attempt === WEBGL_START_ATTEMPTS) {
          throw new Error(`WebGL2 refused a context ${attempt} times: ${seen.refusal}`, {
            cause: error,
          });
        }
        await wait(WEBGL_START_RETRY_MS);
      }
    }
  } finally {
    canvas.removeEventListener("webglcontextcreationerror", onRefused);
  }
}
