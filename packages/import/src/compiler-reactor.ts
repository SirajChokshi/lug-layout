const PROTOCOL_UNSTATED = 0;
const HOST_MODULE = "brr";
const HOST_CLOCK = "now";
const NEARLY_FULL_MEMORY_BYTES = 3 * 2 ** 30;
const OUT_OF_MEMORY_PANIC = /capacity overflow|memory allocation of/iu;
const OUT_OF_MEMORY = "the file needs more memory than the importer has";

interface ReactorExports {
  readonly memory: WebAssembly.Memory;
  readonly request: (length: number) => number;
  readonly call: () => number;
  readonly response: () => number;
  readonly panicLength: (() => number) | null;
  readonly panicMessage: (() => number) | null;
}

interface Instantiated {
  readonly exports: ReactorExports;
  readonly protocol: number;
}

function isMemory(value: unknown): value is WebAssembly.Memory {
  return value instanceof WebAssembly.Memory;
}

function isFunction(value: unknown): value is (...args: number[]) => number {
  return typeof value === "function";
}

function unprovided(from: string, name: string): () => never {
  return () => {
    throw new Error(
      `brick-compile asked the host for ${from}.${name}, which this app doesn't provide`,
    );
  };
}

function hostImports(module: WebAssembly.Module): WebAssembly.Imports {
  const imports: Record<string, Record<string, WebAssembly.ImportValue>> = {};
  for (const { module: from, name, kind } of WebAssembly.Module.imports(module)) {
    if (kind !== "function") {
      throw new Error(
        `brick-compile imports the ${kind} ${from}.${name}, which this app doesn't provide`,
      );
    }
    const scope = imports[from] ?? {};
    scope[name] =
      from === HOST_MODULE && name === HOST_CLOCK
        ? () => performance.now()
        : unprovided(from, name);
    imports[from] = scope;
  }
  return imports;
}

function instantiate(module: WebAssembly.Module): Instantiated {
  const instance = new WebAssembly.Instance(module, hostImports(module));
  const {
    memory,
    brr_protocol,
    brr_request,
    brr_call,
    brr_response,
    brr_panic_length,
    brr_panic_message,
  } = instance.exports;
  if (
    !isMemory(memory) ||
    !isFunction(brr_request) ||
    !isFunction(brr_call) ||
    !isFunction(brr_response)
  ) {
    throw new Error("module is not the brick-compile reactor (missing memory or brr_* exports)");
  }
  return {
    protocol: isFunction(brr_protocol) ? brr_protocol() >>> 0 : PROTOCOL_UNSTATED,
    exports: {
      memory,
      request: brr_request,
      call: brr_call,
      response: brr_response,
      panicLength: isFunction(brr_panic_length) ? brr_panic_length : null,
      panicMessage: isFunction(brr_panic_message) ? brr_panic_message : null,
    },
  };
}

function panicText({ memory, panicLength, panicMessage }: ReactorExports): string {
  if (panicLength === null || panicMessage === null) return "";
  const length = panicLength() >>> 0;
  if (length === 0) return "";
  return new TextDecoder().decode(new Uint8Array(memory.buffer, panicMessage() >>> 0, length));
}

function trapText(error: unknown, panic: string, memoryBytes: number): string {
  if (error instanceof WebAssembly.RuntimeError) {
    const outOfMemory =
      panic === "" ? memoryBytes >= NEARLY_FULL_MEMORY_BYTES : OUT_OF_MEMORY_PANIC.test(panic);
    if (outOfMemory) return OUT_OF_MEMORY;
  }
  return panic === "" ? String(error) : `${String(error)}: ${panic}`;
}

export class CompilerReactor {
  private live: Instantiated;
  private instances = 1;

  constructor(private readonly module: WebAssembly.Module) {
    this.live = instantiate(module);
  }

  get generation(): number {
    return this.instances;
  }

  get protocol(): number {
    return this.live.protocol;
  }

  call(request: Uint8Array): Uint8Array {
    const { exports } = this.live;
    try {
      const at = exports.request(request.length) >>> 0;
      new Uint8Array(exports.memory.buffer, at, request.length).set(request);
      const length = exports.call() >>> 0;
      const from = exports.response() >>> 0;
      return new Uint8Array(exports.memory.buffer, from, length).slice();
    } catch (error) {
      const text = trapText(error, panicText(exports).trim(), exports.memory.buffer.byteLength);
      this.live = instantiate(this.module);
      this.instances++;
      throw new Error(text, { cause: error });
    }
  }
}
