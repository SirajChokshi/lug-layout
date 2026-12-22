import { STUD_LDU } from "@brr/math";

function studText(ldu: number): string {
  const studs = ldu / STUD_LDU;
  return Number.isInteger(studs) ? String(studs) : studs.toFixed(2);
}

export function studsAt(x: number, z: number): string {
  return `stud ${studText(x)}, ${studText(z)}`;
}
