import type { FetchFunction } from "@brr/import";
import type { IAssetCache } from "@brr/storage";

const LIBRARY_KEY = "ldraw-library/";

export function keptLibraryFetch(fetchUrl: FetchFunction, cache: IAssetCache): FetchFunction {
  return async (url) => {
    const key = `${LIBRARY_KEY}${url}`;
    const kept = await cache.get(key).catch(() => undefined);
    if (kept !== undefined) return new Response(kept);
    const response = await fetchUrl(url);
    if (!response.ok) return response;
    const body = await response.arrayBuffer();
    void cache.put(key, new Uint8Array(body)).catch(() => undefined);
    return new Response(body, { status: response.status, headers: response.headers });
  };
}
