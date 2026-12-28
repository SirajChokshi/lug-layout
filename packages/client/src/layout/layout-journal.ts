import { LAYOUT_EDIT, type LayoutEditOp, type LayoutRequest } from "@brr/domain";

const EDIT_HEAD = 3;
const UNHEARD = 0;

type Edit = {
  readonly words: Float64Array;
  readonly at: number;
  readonly length: number;
};

function survivingEdits(journal: ReadonlyArray<LayoutRequest>): {
  readonly edits: ReadonlyArray<Edit>;
  readonly kept: ReadonlySet<number>;
  readonly placed: ReadonlyMap<number, number>;
} {
  const edits: Edit[] = [];
  const placed = new Map<number, number>();
  const fixed = new Map<number, number>();
  const tops = new Map<number, number>();
  let pinned = -1;
  for (const request of journal) {
    if (request.kind !== "batch") continue;
    const { words, count } = request;
    for (let at = 0; at < count;) {
      const length = EDIT_HEAD + (words[at + 2] ?? 0);
      const index = edits.length;
      edits.push({ words, at, length });
      const id = words[at + EDIT_HEAD] ?? 0;
      const op = (words[at + 1] ?? 0) as LayoutEditOp;
      switch (op) {
        case LAYOUT_EDIT.add:
          placed.set(id, index);
          break;
        case LAYOUT_EDIT.remove:
          placed.delete(id);
          tops.delete(id);
          break;
        case LAYOUT_EDIT.insertFixed:
          fixed.set(id, index);
          break;
        case LAYOUT_EDIT.removeFixed:
          fixed.delete(id);
          break;
        case LAYOUT_EDIT.ownerTop:
          tops.set(id, index);
          break;
        case LAYOUT_EDIT.pinModels:
          pinned = index;
          break;
        case LAYOUT_EDIT.clear:
          placed.clear();
          fixed.clear();
          tops.clear();
          break;
        case LAYOUT_EDIT.bridgesChanged:
        case LAYOUT_EDIT.settleWithdrawn:
        case LAYOUT_EDIT.cancelWalk:
        case LAYOUT_EDIT.trackEngine:
          break;
        default: {
          const unhandled: never = op;
          throw new Error(`unhandled layout edit ${String(unhandled)}`);
        }
      }
      at += length;
    }
  }
  const kept = new Set([...placed.values(), ...fixed.values(), ...tops.values()]);
  if (pinned >= 0) kept.add(pinned);
  return { edits, kept, placed };
}

function editBatch(edits: ReadonlyArray<Edit>, kept: ReadonlySet<number>): LayoutRequest | null {
  let count = 0;
  for (const index of kept) count += edits[index]?.length ?? 0;
  if (count === 0) return null;
  const words = new Float64Array(count);
  let to = 0;
  for (let index = 0; index < edits.length; index++) {
    const edit = edits[index];
    if (!edit || !kept.has(index)) continue;
    words.set(edit.words.subarray(edit.at, edit.at + edit.length), to);
    to += edit.length;
  }
  return { kind: "batch", words, count };
}

function isSupport(request: LayoutRequest): boolean {
  if (request.kind !== "engine") return false;
  const op = request.call.op;
  return (
    op === "heldBy" || op === "supportRemove" || op === "supportClear" || op === "supportReplace"
  );
}

function supportOf(
  journal: ReadonlyArray<LayoutRequest>,
  placed: ReadonlyMap<number, number>,
): LayoutRequest | null {
  const supported = new Map<number, number>();
  for (const request of journal) {
    if (request.kind !== "engine") continue;
    const { call } = request;
    if (call.op === "heldBy") {
      const count = call.asked[0] ?? 0;
      for (let k = 0; k < count; k++) {
        supported.set(call.asked[1 + k * 2] ?? 0, call.asked[2 + k * 2] ?? 0);
      }
    } else if (call.op === "supportRemove") supported.delete(call.node);
    else if (call.op === "supportClear") supported.clear();
  }
  const asked = new Int32Array(1 + supported.size * 2);
  let count = 0;
  for (const [node, stands] of supported) {
    if (!placed.has(node)) continue;
    asked[1 + count * 2] = node;
    asked[2 + count * 2] = stands;
    count++;
  }
  if (count === 0) return null;
  asked[0] = count;
  return {
    kind: "engine",
    call: { op: "heldBy", ticket: UNHEARD, asked: asked.slice(0, 1 + count * 2) },
  };
}

export function compactedJournal(
  journal: ReadonlyArray<LayoutRequest>,
  roads: ReadonlySet<LayoutRequest>,
): LayoutRequest[] {
  const { edits, kept, placed } = survivingEdits(journal);
  const compacted: LayoutRequest[] = [];
  for (const request of journal) {
    if (request.kind === "batch" || isSupport(request)) continue;
    if (request.kind === "roads" && !roads.has(request)) continue;
    compacted.push(request);
  }
  const batch = editBatch(edits, kept);
  if (batch) compacted.push(batch);
  const support = supportOf(journal, placed);
  if (support) compacted.push(support);
  return compacted;
}
