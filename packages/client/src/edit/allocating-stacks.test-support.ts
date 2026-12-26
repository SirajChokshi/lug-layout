import { Session } from "node:inspector/promises";

const ALLOCATING_STACKS = 8;

interface AllocationNode {
  readonly selfSize: number;
  readonly callFrame: {
    readonly functionName: string;
    readonly url: string;
  };
  readonly children: ReadonlyArray<AllocationNode>;
}

interface StackSampling {
  readonly calls: number;
  readonly samplingBytes: number;
  readonly framesPerStack: number;
  readonly subject: string | null;
}

function frameName({ callFrame }: AllocationNode): string {
  const file = callFrame.url.slice(callFrame.url.lastIndexOf("/") + 1);
  return `${callFrame.functionName || "(anonymous)"} (${file})`;
}

function stacksUnder(
  node: AllocationNode,
  subject: string | null,
  depth: number,
  callers: ReadonlyArray<string>,
  within: boolean,
  out: Map<string, number>,
): void {
  const inside = within || node.callFrame.functionName === subject;
  const stack = [frameName(node), ...callers].slice(0, depth);
  if (inside && node.selfSize > 0) {
    const key = stack.join(" < ");
    out.set(key, (out.get(key) ?? 0) + node.selfSize);
  }
  for (const child of node.children) stacksUnder(child, subject, depth, stack, inside, out);
}

export async function allocatingStacks(
  run: () => void,
  { calls, samplingBytes, framesPerStack, subject }: StackSampling,
): Promise<ReadonlyArray<string>> {
  const session = new Session();
  session.connect();
  await session.post("HeapProfiler.enable");
  await session.post("HeapProfiler.startSampling", {
    samplingInterval: samplingBytes,
    includeObjectsCollectedByMajorGC: true,
    includeObjectsCollectedByMinorGC: true,
  });
  for (let call = 0; call < calls; call++) run();
  const { profile } = await session.post("HeapProfiler.stopSampling");
  session.disconnect();
  const stacks = new Map<string, number>();
  stacksUnder(profile.head, subject, framesPerStack, [], subject === null, stacks);
  return [...stacks]
    .toSorted((a, b) => b[1] - a[1])
    .slice(0, ALLOCATING_STACKS)
    .map(([stack, bytes]) => `${(bytes / calls).toFixed(1)} B a call: ${stack}`);
}
