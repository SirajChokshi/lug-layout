import { contentSha256 } from "@brr/storage";
import { errorText } from "../edit/error-text.ts";
import type { ModelSource } from "./placeable-catalog.ts";

export interface SourceRefusal {
  readonly reason: string;
  readonly transient: boolean;
}

const HTTP_SERVER_ERROR = 500;
const HTTP_TOO_MANY_REQUESTS = 429;

export function transientStatus(status: number): boolean {
  return status === HTTP_TOO_MANY_REQUESTS || status >= HTTP_SERVER_ERROR;
}

export async function pinnedSourceBytes(
  source: ModelSource,
  fetchUrl: (url: string) => Promise<Response>,
): Promise<Uint8Array | SourceRefusal> {
  let bytes: Uint8Array;
  try {
    const response = await fetchUrl(source.url);
    if (!response.ok) {
      return {
        reason: `its LDraw file couldn't be downloaded (HTTP ${response.status})`,
        transient: transientStatus(response.status),
      };
    }
    bytes = new Uint8Array(await response.arrayBuffer());
  } catch (error) {
    return {
      reason: `its LDraw file couldn't be downloaded: ${errorText(error)}`,
      transient: true,
    };
  }
  return (await contentSha256(bytes)) === source.sha256
    ? bytes
    : {
        reason: `the downloaded ${source.file} isn't the file its SHA-256 pins`,
        transient: false,
      };
}
