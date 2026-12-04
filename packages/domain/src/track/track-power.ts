export const RAILS_UNKNOWN = 0;
export const RAILS_POWERED = 1;
export const RAILS_UNPOWERED = 2;

export interface RailColoredConnector {
  readonly railColor?: number | null | undefined;
}

export function pieceRails(
  connectors: ReadonlyArray<RailColoredConnector>,
  contactColors: ReadonlySet<number>,
): number {
  let powered = false;
  let unpowered = false;
  for (const { railColor } of connectors) {
    if (railColor === undefined || railColor === null) continue;
    if (contactColors.has(railColor)) powered = true;
    else unpowered = true;
  }
  if (powered === unpowered) return RAILS_UNKNOWN;
  return powered ? RAILS_POWERED : RAILS_UNPOWERED;
}
