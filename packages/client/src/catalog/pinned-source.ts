import { contentSha256 } from "@brr/storage";
import { errorText } from "../edit/error-text.ts";
import type { ModelSource } from "./placeable-catalog.ts";

export async function pinnedSourceBytes(source: ModelSource): Promise<Uint8Array | string> {
  let response: Response;
  let bytes: Uint8Array;
  try {
    response = await fetch(source.url);
    bytes = new Uint8Array(await response.arrayBuffer());
  } catch (error) {
    return `its LDraw file couldn't be downloaded: ${errorText(error)}`;
  }
  if (!response.ok) return `its LDraw file couldn't be downloaded (HTTP ${response.status})`;
  return (await contentSha256(bytes)) === source.sha256
    ? bytes
    : `the downloaded ${source.file} isn't the file its SHA-256 pins`;
}
