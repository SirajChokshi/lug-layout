import { AssetStalledError } from "./asset-stalled-error.ts";
import { PartBundleUnreachable } from "./part-bundle-unreachable.ts";

const NOT_FOUND = 404;
const GONE = 410;
const TOO_MANY_REQUESTS = 429;
const FIRST_SERVER_ERROR = 500;

export class AssetResponseError extends Error {
  constructor(
    readonly url: string,
    readonly status: number,
    readonly retryAfterMs: number | null = null,
  ) {
    super(`GET ${url} failed with ${status}`);
  }
}

function causeOf(error: unknown): unknown {
  return error instanceof PartBundleUnreachable ? error.cause : error;
}

export function assetUnanswered(error: unknown): boolean {
  const cause = causeOf(error);
  if (cause instanceof AssetResponseError) {
    return cause.status === TOO_MANY_REQUESTS || cause.status >= FIRST_SERVER_ERROR;
  }
  return cause instanceof TypeError || cause instanceof AssetStalledError;
}

export function assetRemoved(error: unknown): boolean {
  const cause = causeOf(error);
  return (
    cause instanceof AssetResponseError && (cause.status === NOT_FOUND || cause.status === GONE)
  );
}
