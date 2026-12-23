import type { FetchFunction } from "@brr/import";
import type { IAssetCache } from "@brr/storage";

export const LIBRARY_KEY = "ldraw-library/";
export const BUNDLE_CONNECTORS_KEY = "bundle-connectors/";

export function keptFetch(
  fetchUrl: FetchFunction,
  cache: IAssetCache,
  prefix: string,
): FetchFunction {
  return async (url) => {
    const key = `${prefix}${url}`;
    const kept = await cache.get(key).catch(() => undefined);
    if (kept !== undefined) return new Response(kept);
    const response = await fetchUrl(url);
    if (!response.ok) return response;
    const body = await response.arrayBuffer();
    await cache.put(key, new Uint8Array(body)).catch(() => undefined);
    return new Response(body, { status: response.status, headers: response.headers });
  };
}
