const IDENTITY_AT_ORIGIN = "0 0 0 1 0 0 0 1 0 0 0 1";

export function libraryPartBytes(id: string, color: number): Uint8Array {
  return new TextEncoder().encode(`1 ${color} ${IDENTITY_AT_ORIGIN} ${id}.dat\n`);
}
