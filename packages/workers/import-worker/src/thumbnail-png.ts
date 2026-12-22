import { encodePng, renderThumbnail, THUMBNAIL_PX } from "@brr/catalog/thumbnail";
import type { ThumbnailRequest } from "@brr/import";

const BINARY_STRING_CHUNK = 0x8000;

async function zlibDeflate(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let at = 0; at < bytes.length; at += BINARY_STRING_CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(at, at + BINARY_STRING_CHUNK));
  }
  return btoa(binary);
}

export async function thumbnailDataUrl({ scene, colors }: ThumbnailRequest): Promise<string> {
  const pixels = renderThumbnail(scene, colors);
  const png = await encodePng(THUMBNAIL_PX, THUMBNAIL_PX, pixels, zlibDeflate);
  return `data:image/png;base64,${base64(png)}`;
}
