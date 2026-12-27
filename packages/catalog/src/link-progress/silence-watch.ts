import { AssetStalledError } from "../asset-stalled-error.ts";
import type { ILinkProgress } from "./link-progress.ts";
import { LINK_SILENCE_LIMIT_MS } from "./silence-limit.ts";

interface MarkedBody {
  readonly chunks: Uint8Array[];
  readonly length: number;
}

export class SilenceWatch {
  readonly signal: AbortSignal;
  readonly stalled: Promise<never>;
  private timer: ReturnType<typeof setTimeout>;
  private silenceMs: () => number;

  constructor(url: string, link: ILinkProgress) {
    const controller = new AbortController();
    const { promise, reject } = Promise.withResolvers<never>();
    this.signal = controller.signal;
    this.stalled = promise;
    this.silenceMs = () => link.silenceMs();
    const check = (): void => {
      const remainingMs = LINK_SILENCE_LIMIT_MS - this.silenceMs();
      if (remainingMs > 0) {
        this.timer = setTimeout(check, Math.ceil(remainingMs));
        return;
      }
      reject(new AssetStalledError(url, LINK_SILENCE_LIMIT_MS));
      controller.abort();
    };
    this.timer = setTimeout(check, LINK_SILENCE_LIMIT_MS);
  }

  markBodyProgress(): void {
    const at = performance.now();
    this.silenceMs = () => performance.now() - at;
  }

  stop(): void {
    clearTimeout(this.timer);
  }
}

export async function silenceBounded<T>(
  url: string,
  link: ILinkProgress,
  read: (watch: SilenceWatch) => Promise<T>,
): Promise<T> {
  const watch = new SilenceWatch(url, link);
  try {
    return await Promise.race([watch.stalled, read(watch)]);
  } finally {
    watch.stop();
  }
}

export async function markedBody(
  body: ReadableStream<Uint8Array>,
  link: ILinkProgress,
  watch: SilenceWatch,
): Promise<MarkedBody> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  watch.markBodyProgress();
  for (let read = await reader.read(); !read.done; read = await reader.read()) {
    link.markProgress();
    watch.markBodyProgress();
    chunks.push(read.value);
    length += read.value.byteLength;
  }
  return { chunks, length };
}
