export const TEST_AUTHOR = "lug-layout tests";

export function moduleFile(name: string, lines: ReadonlyArray<string>): Uint8Array {
  return new TextEncoder().encode(
    [`0 ${name}`, `0 Name: ${name}`, `0 Author: ${TEST_AUTHOR}`, ...lines, ""].join("\n"),
  );
}

const ALONG_Z = "0 0 1 0 1 0 -1 0 0";
const SHOP_ROWS = [-280, -200, -120, -40, 40, 120, 200, 280];
export const MY_MODULAR_SHOP = moduleFile("my-modular-shop.ldr", [
  "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
  ...SHOP_ROWS.map((z) => `1 71 300 -8 ${z} ${ALONG_Z} 87079.dat`),
  ...SHOP_ROWS.flatMap((z) => [
    `1 4 -300 -24 ${z} ${ALONG_Z} 3001.dat`,
    `1 4 -300 -48 ${z} ${ALONG_Z} 3001.dat`,
    `1 72 -300 -56 ${z} ${ALONG_Z} 87079.dat`,
  ]),
  ...[-120, 120].flatMap((x) => [
    `1 0 ${x} -24 310 1 0 0 0 1 0 0 0 1 3700.dat`,
    `1 0 ${x} -24 -310 1 0 0 0 1 0 0 0 1 3700.dat`,
    `1 0 ${x} -14 320 ${ALONG_Z} 2780.dat`,
  ]),
]);
export const MY_WALK_THROUGH_SHOP = moduleFile("my-walk-through-shop.ldr", [
  "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
  ...SHOP_ROWS.flatMap((z) => [-300, 300].map((x) => `1 71 ${x} -8 ${z} ${ALONG_Z} 87079.dat`)),
  ...[-120, 120].flatMap((x) => [
    `1 0 ${x} -24 310 1 0 0 0 1 0 0 0 1 3700.dat`,
    `1 0 ${x} -24 -310 1 0 0 0 1 0 0 0 1 3700.dat`,
    `1 0 ${x} -14 320 ${ALONG_Z} 2780.dat`,
  ]),
]);
