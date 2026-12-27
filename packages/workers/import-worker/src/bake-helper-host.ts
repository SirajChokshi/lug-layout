import { BakeCache, bakeTransferables, type IByteCache } from "@brr/import";
import { BAKE_HELPER_PROTOCOL, RpcEndpoint } from "@brr/rpc";
import type { LoadedCompiler } from "./compiler-loader.ts";
import type {
  BakeHelperReply,
  BakeHelperRequest,
  LibraryDelta,
  RecordDelta,
} from "./bake-helper-protocol.ts";

interface HeldLibrary {
  key: string;
  readonly files: Map<string, string>;
  readonly absent: Set<string>;
}

interface HeldRecords {
  key: string;
  readonly files: Map<string, Uint8Array>;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function serveBakes(
  port: MessagePort,
  compilerFor: () => Promise<LoadedCompiler>,
  cache: IByteCache,
): void {
  const endpoint = new RpcEndpoint<BakeHelperReply, BakeHelperRequest>(port, BAKE_HELPER_PROTOCOL);
  const library: HeldLibrary = { key: "", files: new Map(), absent: new Set() };
  const snapshotWith = (delta: LibraryDelta): HeldLibrary => {
    if (delta.key !== library.key) {
      library.key = delta.key;
      library.files.clear();
      library.absent.clear();
    }
    for (const [path, text] of delta.files) library.files.set(path, text);
    for (const path of delta.absent) library.absent.add(path);
    return { key: library.key, files: new Map(library.files), absent: new Set(library.absent) };
  };
  const records: HeldRecords = { key: "", files: new Map() };
  const recordsWith = (delta: RecordDelta | null): HeldRecords | null => {
    if (delta === null) return null;
    if (delta.key !== records.key) {
      records.key = delta.key;
      records.files.clear();
    }
    for (const [reference, bytes] of delta.files) records.files.set(reference, bytes);
    const offered = new Set(delta.references);
    for (const reference of records.files.keys()) {
      if (!offered.has(reference)) records.files.delete(reference);
    }
    return { key: records.key, files: new Map(records.files) };
  };
  endpoint.listen((request, id) => {
    const held = snapshotWith(request.library);
    const shelved = recordsWith(request.records);
    compilerFor()
      .then(({ compiler, key }) => {
        compiler.useFlexibleDonors(request.flexibleDonors);
        return new BakeCache(key, cache).bake(compiler, request.request, held, shelved);
      })
      .then(
        ({ outcome, cached, fresh }) =>
          endpoint.reply(id, { kind: "settled", outcome, cached, fresh }, [
            ...(outcome.status === "baked" ? bakeTransferables(outcome) : []),
            ...(fresh === null ? [] : [fresh.reply.buffer]),
          ]),
        (error: unknown) => endpoint.reply(id, { kind: "threw", message: messageOf(error) }),
      );
  });
  port.start();
}
