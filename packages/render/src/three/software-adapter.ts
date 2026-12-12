const SOFTWARE_RASTERIZERS = /swiftshader|llvmpipe|lavapipe|softpipe|basic render|software/iu;

export function isSoftwareRasterizer(adapter: string): boolean {
  return SOFTWARE_RASTERIZERS.test(adapter);
}
