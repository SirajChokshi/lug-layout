interface IndexedBlending {
  blendFuncSeparateiOES(
    index: number,
    srcRGB: number,
    dstRGB: number,
    srcAlpha: number,
    dstAlpha: number,
  ): void;
  blendEquationSeparateiOES(index: number, modeRGB: number, modeAlpha: number): void;
}

const UNKNOWN = -1;
const STRIDE = 6;
const EQUATION = 4;

function isIndexedBlending(value: unknown): value is IndexedBlending {
  return (
    typeof value === "object" &&
    value !== null &&
    "blendFuncSeparateiOES" in value &&
    typeof value.blendFuncSeparateiOES === "function" &&
    "blendEquationSeparateiOES" in value &&
    typeof value.blendEquationSeparateiOES === "function"
  );
}

export function cacheWebGlBlending(gl: WebGL2RenderingContext, backend: unknown): void {
  if (typeof backend !== "object" || backend === null || !("drawBuffersIndexedExt" in backend))
    return;
  const extension: unknown = backend.drawBuffersIndexedExt;
  if (!isIndexedBlending(extension)) return;
  const count: unknown = gl.getParameter(gl.MAX_DRAW_BUFFERS);
  if (typeof count !== "number" || count <= 0) return;

  const cached = new Float64Array(count * STRIDE).fill(UNKNOWN);
  const indexedFunc = extension.blendFuncSeparateiOES.bind(extension);
  const indexedEquation = extension.blendEquationSeparateiOES.bind(extension);
  const func = gl.blendFunc.bind(gl);
  const funcSeparate = gl.blendFuncSeparate.bind(gl);
  const equation = gl.blendEquation.bind(gl);
  const equationSeparate = gl.blendEquationSeparate.bind(gl);

  function sameFunc(
    index: number,
    srcRGB: number,
    dstRGB: number,
    srcAlpha: number,
    dstAlpha: number,
  ): boolean {
    const at = index * STRIDE;
    return (
      cached[at] === srcRGB &&
      cached[at + 1] === dstRGB &&
      cached[at + 2] === srcAlpha &&
      cached[at + 3] === dstAlpha
    );
  }

  function rememberFunc(
    index: number,
    srcRGB: number,
    dstRGB: number,
    srcAlpha: number,
    dstAlpha: number,
  ): void {
    const at = index * STRIDE;
    cached[at] = srcRGB;
    cached[at + 1] = dstRGB;
    cached[at + 2] = srcAlpha;
    cached[at + 3] = dstAlpha;
  }

  function allFuncsSame(
    srcRGB: number,
    dstRGB: number,
    srcAlpha: number,
    dstAlpha: number,
  ): boolean {
    for (let i = 0; i < cached.length / STRIDE; i++) {
      if (!sameFunc(i, srcRGB, dstRGB, srcAlpha, dstAlpha)) return false;
    }
    return true;
  }

  function rememberAllFuncs(
    srcRGB: number,
    dstRGB: number,
    srcAlpha: number,
    dstAlpha: number,
  ): void {
    for (let i = 0; i < cached.length / STRIDE; i++)
      rememberFunc(i, srcRGB, dstRGB, srcAlpha, dstAlpha);
  }

  function allEquationsSame(modeRGB: number, modeAlpha: number): boolean {
    for (let at = EQUATION; at < cached.length; at += STRIDE) {
      if (cached[at] !== modeRGB || cached[at + 1] !== modeAlpha) return false;
    }
    return true;
  }

  function rememberAllEquations(modeRGB: number, modeAlpha: number): void {
    for (let at = EQUATION; at < cached.length; at += STRIDE) {
      cached[at] = modeRGB;
      cached[at + 1] = modeAlpha;
    }
  }

  extension.blendFuncSeparateiOES = (index, srcRGB, dstRGB, srcAlpha, dstAlpha): void => {
    if (!Number.isInteger(index) || index < 0 || index >= cached.length / STRIDE) {
      indexedFunc(index, srcRGB, dstRGB, srcAlpha, dstAlpha);
      return;
    }
    if (sameFunc(index, srcRGB, dstRGB, srcAlpha, dstAlpha)) return;
    indexedFunc(index, srcRGB, dstRGB, srcAlpha, dstAlpha);
    rememberFunc(index, srcRGB, dstRGB, srcAlpha, dstAlpha);
  };

  extension.blendEquationSeparateiOES = (index, modeRGB, modeAlpha): void => {
    if (!Number.isInteger(index) || index < 0 || index >= cached.length / STRIDE) {
      indexedEquation(index, modeRGB, modeAlpha);
      return;
    }
    const at = index * STRIDE + EQUATION;
    if (cached[at] === modeRGB && cached[at + 1] === modeAlpha) return;
    indexedEquation(index, modeRGB, modeAlpha);
    cached[at] = modeRGB;
    cached[at + 1] = modeAlpha;
  };

  gl.blendFunc = (src, dst): void => {
    if (allFuncsSame(src, dst, src, dst)) return;
    func(src, dst);
    rememberAllFuncs(src, dst, src, dst);
  };

  gl.blendFuncSeparate = (srcRGB, dstRGB, srcAlpha, dstAlpha): void => {
    if (allFuncsSame(srcRGB, dstRGB, srcAlpha, dstAlpha)) return;
    funcSeparate(srcRGB, dstRGB, srcAlpha, dstAlpha);
    rememberAllFuncs(srcRGB, dstRGB, srcAlpha, dstAlpha);
  };

  gl.blendEquation = (mode): void => {
    if (allEquationsSame(mode, mode)) return;
    equation(mode);
    rememberAllEquations(mode, mode);
  };

  gl.blendEquationSeparate = (modeRGB, modeAlpha): void => {
    if (allEquationsSame(modeRGB, modeAlpha)) return;
    equationSeparate(modeRGB, modeAlpha);
    rememberAllEquations(modeRGB, modeAlpha);
  };

  const forget = (): void => {
    cached.fill(UNKNOWN);
  };
  gl.canvas.addEventListener("webglcontextlost", forget);
  gl.canvas.addEventListener("webglcontextrestored", forget);
}
