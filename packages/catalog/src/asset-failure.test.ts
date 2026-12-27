import { expect, it } from "vitest";
import { assetRemoved, assetUnanswered } from "./asset-failure.ts";
import { AssetResponseError } from "./asset-response-error.ts";
import { AssetStalledError } from "./asset-stalled-error.ts";
import { PartBundleUnreachable } from "./part-bundle-unreachable.ts";

const URL_ASKED = "https://parts.test/far/parts.json";

it.each([
  { failure: new TypeError("Failed to fetch"), unanswered: true, removed: false },
  { failure: new AssetStalledError(URL_ASKED, 55_000), unanswered: true, removed: false },
  { failure: new AssetResponseError(URL_ASKED, 429), unanswered: true, removed: false },
  { failure: new AssetResponseError(URL_ASKED, 502), unanswered: true, removed: false },
  { failure: new AssetResponseError(URL_ASKED, 404), unanswered: false, removed: true },
  { failure: new AssetResponseError(URL_ASKED, 410), unanswered: false, removed: true },
  { failure: new AssetResponseError(URL_ASKED, 403), unanswered: false, removed: false },
  { failure: new SyntaxError("Unexpected token"), unanswered: false, removed: false },
])(
  "tells an unanswered read from a removed file, also inside an unreachable bundle: $failure",
  ({ failure, unanswered, removed }) => {
    const wrapped = new PartBundleUnreachable("the bundle is unreachable", { cause: failure });

    expect([failure, wrapped].map(assetUnanswered)).toEqual([unanswered, unanswered]);
    expect([failure, wrapped].map(assetRemoved)).toEqual([removed, removed]);
  },
);
