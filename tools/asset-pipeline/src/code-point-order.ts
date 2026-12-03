const FIRST_SURROGATE = 0xd800;
const FIRST_AFTER_SURROGATES = 0xe000;
const SURROGATES_SHIFT_PAST_BMP_TAIL = 0x2000;
const BMP_TAIL_SHIFT_BEFORE_SURROGATES = 0x800;

function codePointRank(codeUnit: number): number {
  if (codeUnit < FIRST_SURROGATE) return codeUnit;
  return codeUnit < FIRST_AFTER_SURROGATES
    ? codeUnit + SURROGATES_SHIFT_PAST_BMP_TAIL
    : codeUnit - BMP_TAIL_SHIFT_BEFORE_SURROGATES;
}

export function byCodePoints(a: string, b: string): number {
  const shared = Math.min(a.length, b.length);
  for (let index = 0; index < shared; index++) {
    const left = a.charCodeAt(index);
    const right = b.charCodeAt(index);
    if (left !== right) return codePointRank(left) - codePointRank(right);
  }
  return a.length - b.length;
}
