export const ASSEMBLY_ROOT = 0;
export const NO_NODE = -1;
const NO_SUBMODEL = -1;

export type AssemblyNodeKind = "model" | "submodel" | "loose" | "vehicle";

export interface AssemblySubmodels {
  readonly count: number;
  readonly parent: ArrayLike<number>;
  readonly ofPart: ArrayLike<number>;
  readonly names: ReadonlyArray<string>;
}

export interface AssemblyVehicle {
  readonly instances: ArrayLike<number>;
}

export interface AssemblySource {
  readonly name: string;
  readonly instanceCount: number;
  readonly submodels: AssemblySubmodels;
  readonly vehicles: ReadonlyArray<AssemblyVehicle>;
}

interface DraftNode {
  readonly parent: number;
  kind: AssemblyNodeKind;
  readonly name: string;
  readonly submodel: number;
  readonly vehicle: number;
  readonly children: number[];
  own: number[];
}

const NO_VEHICLE = -1;
const SUBMODEL_TOKEN = "s";
const VEHICLE_TOKEN = "v";
const LOOSE_TOKEN = "l";

class Draft {
  readonly nodes: DraftNode[] = [];

  add(
    parent: number,
    kind: AssemblyNodeKind,
    name: string,
    submodel: number,
    vehicle = NO_VEHICLE,
  ): number {
    const id = this.nodes.length;
    this.nodes.push({ parent, kind, name, submodel, vehicle, children: [], own: [] });
    if (parent !== NO_NODE) this.node(parent).children.push(id);
    return id;
  }

  node(id: number): DraftNode {
    const node = this.nodes[id];
    if (!node) throw new RangeError(`assembly node ${id} doesn't exist`);
    return node;
  }

  subtreeCount(id: number): number {
    const node = this.node(id);
    let count = node.own.length;
    for (const child of node.children) count += this.subtreeCount(child);
    return count;
  }

  holders(instanceCount: number): Int32Array {
    const holder = new Int32Array(instanceCount).fill(NO_NODE);
    this.nodes.forEach((node, id) => {
      for (const instance of node.own) holder[instance] = id;
    });
    return holder;
  }

  token(id: number): string {
    const node = this.node(id);
    if (node.parent === NO_NODE) return "";
    if (node.submodel !== NO_SUBMODEL) return `${SUBMODEL_TOKEN}${node.submodel}`;
    if (node.vehicle !== NO_VEHICLE) return `${VEHICLE_TOKEN}${node.vehicle}`;
    return `${LOOSE_TOKEN}${this.token(node.parent)}`;
  }

  ancestry(id: number): number[] {
    const chain: number[] = [];
    for (let at = id; at !== NO_NODE; at = this.node(at).parent) chain.push(at);
    return chain.toReversed();
  }
}

function checkedIndex(value: number | undefined, below: number, what: string): number {
  if (value === undefined || !Number.isInteger(value) || value < NO_NODE || value >= below) {
    throw new RangeError(`${what} ${String(value)} is outside the ${below} the model has`);
  }
  return value;
}

function draftFromSubmodels(source: AssemblySource): Draft {
  const { submodels, instanceCount } = source;
  if (submodels.names.length !== submodels.count) {
    throw new RangeError(
      `${submodels.count} sub-model instances need ${submodels.count} names, got ${submodels.names.length}`,
    );
  }
  const draft = new Draft();
  draft.add(NO_NODE, "model", source.name, NO_SUBMODEL);
  const nodeOf = new Int32Array(submodels.count);
  for (let s = 0; s < submodels.count; s++) {
    const parent = checkedIndex(submodels.parent[s], s, `sub-model ${s}'s parent`);
    const holder = parent === NO_SUBMODEL ? ASSEMBLY_ROOT : (nodeOf[parent] ?? ASSEMBLY_ROOT);
    nodeOf[s] = draft.add(holder, "submodel", submodels.names[s] ?? "", s);
  }
  for (let i = 0; i < instanceCount; i++) {
    const submodel = checkedIndex(
      submodels.ofPart[i],
      submodels.count,
      `part instance ${i}'s sub-model`,
    );
    const holder = submodel === NO_SUBMODEL ? ASSEMBLY_ROOT : (nodeOf[submodel] ?? ASSEMBLY_ROOT);
    draft.node(holder).own.push(i);
  }
  for (let id = 0; id < draft.nodes.length; id++) {
    const node = draft.node(id);
    if (node.children.length === 0 || node.own.length === 0) continue;
    const loose = draft.add(id, "loose", "", NO_SUBMODEL);
    draft.node(loose).own = node.own;
    node.own = [];
  }
  return draft;
}

function lowestCommonNode(draft: Draft, holders: ReadonlyArray<number>): number {
  const [first, ...rest] = holders;
  if (first === undefined) return NO_NODE;
  let common = draft.ancestry(first);
  for (const holder of rest) {
    const chain = draft.ancestry(holder);
    let shared = 0;
    while (shared < common.length && shared < chain.length && common[shared] === chain[shared]) {
      shared++;
    }
    common = common.slice(0, shared);
  }
  return common.at(-1) ?? NO_NODE;
}

function carveVehicle(
  draft: Draft,
  instances: ReadonlyArray<number>,
  instanceCount: number,
  index: number,
): void {
  const holder = draft.holders(instanceCount);
  const inVehicle = new Set(instances);
  const holders = instances.map((instance) => holder[instance] ?? NO_NODE);
  if (holders.some((node) => node === NO_NODE)) return;
  const lowest = lowestCommonNode(draft, holders);
  if (lowest === NO_NODE) return;
  const common = draft.node(lowest).kind === "loose" ? draft.node(lowest).parent : lowest;
  const node = draft.node(common);
  if (draft.subtreeCount(common) === inVehicle.size) {
    node.kind = "vehicle";
    return;
  }
  const whole: number[] = [];
  for (const child of node.children) {
    const member = draft.node(child);
    const total = draft.subtreeCount(child);
    const inside = countInside(draft, child, inVehicle);
    if (inside === 0) continue;
    if (member.kind === "loose") continue;
    if (inside !== total) return;
    whole.push(child);
  }
  const vehicle = draft.add(common, "vehicle", "", NO_SUBMODEL, index);
  for (const child of whole) reparent(draft, child, vehicle);
  const takeOwn = (from: DraftNode): void => {
    draft.node(vehicle).own.push(...from.own.filter((instance) => inVehicle.has(instance)));
    from.own = from.own.filter((instance) => !inVehicle.has(instance));
  };
  for (const child of node.children) {
    const member = draft.node(child);
    if (member.kind === "loose") takeOwn(member);
  }
  if (node.own.length > 0) {
    const loose = draft.add(common, "loose", "", NO_SUBMODEL);
    draft.node(loose).own = node.own.filter((instance) => !inVehicle.has(instance));
    takeOwn(node);
    node.own = [];
  }
  const own = draft.node(vehicle).own;
  if (own.length > 0 && draft.node(vehicle).children.length > 0) {
    const loose = draft.add(vehicle, "loose", "", NO_SUBMODEL);
    draft.node(loose).own = own;
    draft.node(vehicle).own = [];
  }
}

function countInside(draft: Draft, id: number, set: ReadonlySet<number>): number {
  const node = draft.node(id);
  let count = node.own.filter((instance) => set.has(instance)).length;
  for (const child of node.children) count += countInside(draft, child, set);
  return count;
}

function reparent(draft: Draft, child: number, to: number): void {
  const node = draft.node(child);
  const from = draft.node(node.parent);
  from.children.splice(from.children.indexOf(child), 1);
  draft.nodes[child] = { ...node, parent: to };
  draft.node(to).children.push(child);
}

function vehicleInstances(vehicle: AssemblyVehicle, instanceCount: number): number[] {
  const instances: number[] = [];
  for (let k = 0; k < vehicle.instances.length; k++) {
    instances.push(checkedIndex(vehicle.instances[k], instanceCount, "vehicle instance"));
  }
  return [...new Set(instances)].filter((instance) => instance !== NO_NODE);
}

export class ModelAssembly {
  readonly size: number;
  private readonly parents: Int32Array;
  private readonly kinds: ReadonlyArray<AssemblyNodeKind>;
  private readonly names: ReadonlyArray<string>;
  private readonly submodels: Int32Array;
  private readonly depths: Uint16Array;
  private readonly childLists: ReadonlyArray<ReadonlyArray<number>>;
  private readonly first: Uint32Array;
  private readonly last: Uint32Array;
  private readonly order: Uint32Array;
  private readonly holder: Int32Array;
  private readonly tokens: ReadonlyArray<string>;
  private readonly byToken: ReadonlyMap<string, number>;

  private constructor(draft: Draft, instanceCount: number) {
    const kept = draft.nodes.map((_, id) => draft.subtreeCount(id) > 0);
    const keptChildren = (id: number): number[] =>
      draft.node(id).children.filter((child) => kept[child]);
    let top = ASSEMBLY_ROOT;
    for (let only = keptChildren(top); only.length === 1 && draft.node(top).own.length === 0;) {
      top = only[0] ?? top;
      only = keptChildren(top);
    }
    const renumber = new Int32Array(draft.nodes.length).fill(NO_NODE);
    const visit: number[] = [];
    const walk = (id: number): void => {
      renumber[id] = visit.length;
      visit.push(id);
      for (const child of keptChildren(id)) walk(child);
    };
    walk(top);
    this.size = visit.length;
    this.parents = new Int32Array(this.size);
    this.submodels = new Int32Array(this.size);
    this.depths = new Uint16Array(this.size);
    this.first = new Uint32Array(this.size);
    this.last = new Uint32Array(this.size);
    this.order = new Uint32Array(instanceCount);
    this.holder = new Int32Array(instanceCount).fill(NO_NODE);
    const kinds: AssemblyNodeKind[] = [];
    const names: string[] = [];
    const tokens: string[] = [];
    const childLists: number[][] = [];
    let at = 0;
    const place = (id: number): void => {
      const node = draft.node(id);
      const own = renumber[id] ?? NO_NODE;
      this.first[own] = at;
      for (const instance of node.own) {
        this.order[at++] = instance;
        this.holder[instance] = own;
      }
      for (const child of keptChildren(id)) place(child);
      this.last[own] = at;
    };
    const root = draft.node(ASSEMBLY_ROOT);
    visit.forEach((id, own) => {
      const node = draft.node(id);
      const atTop = id === top;
      const parent = atTop ? NO_NODE : (renumber[node.parent] ?? NO_NODE);
      this.parents[own] = parent;
      this.submodels[own] = node.submodel;
      this.depths[own] = parent === NO_NODE ? 0 : (this.depths[parent] ?? 0) + 1;
      kinds.push(atTop && node.kind !== "vehicle" ? root.kind : node.kind);
      names.push(atTop ? root.name : node.name);
      tokens.push(atTop ? "" : draft.token(id));
      childLists.push(keptChildren(id).map((child) => renumber[child] ?? NO_NODE));
    });
    place(top);
    if (at !== instanceCount) {
      throw new Error(`the assembly holds ${at} of the model's ${instanceCount} part instances`);
    }
    this.kinds = kinds;
    this.names = names;
    this.tokens = tokens;
    this.byToken = new Map(tokens.map((token, node) => [token, node]));
    this.childLists = childLists;
  }

  static of(source: AssemblySource): ModelAssembly {
    const draft = draftFromSubmodels(source);
    source.vehicles.forEach((vehicle, index) => {
      const instances = vehicleInstances(vehicle, source.instanceCount);
      carveVehicle(draft, instances, source.instanceCount, index);
    });
    for (const node of draft.nodes) {
      node.children.sort(
        (a, b) => Number(draft.node(a).kind === "loose") - Number(draft.node(b).kind === "loose"),
      );
    }
    return new ModelAssembly(draft, source.instanceCount);
  }

  static whole(name: string, instanceCount: number): ModelAssembly {
    const draft = new Draft();
    draft.add(NO_NODE, "model", name, NO_SUBMODEL);
    draft.node(ASSEMBLY_ROOT).own = Array.from({ length: instanceCount }, (_, i) => i);
    return new ModelAssembly(draft, instanceCount);
  }

  get instanceCount(): number {
    return this.order.length;
  }

  private checked(node: number): number {
    if (!Number.isInteger(node) || node < 0 || node >= this.size) {
      throw new RangeError(`assembly node ${node} is outside the ${this.size} nodes`);
    }
    return node;
  }

  parentOf(node: number): number {
    return this.parents[this.checked(node)] ?? NO_NODE;
  }

  kindOf(node: number): AssemblyNodeKind {
    return this.kinds[this.checked(node)] ?? "model";
  }

  nameOf(node: number): string {
    return this.names[this.checked(node)] ?? "";
  }

  tokenOf(node: number): string {
    return this.tokens[this.checked(node)] ?? "";
  }

  nodeWithToken(token: string): number {
    return this.byToken.get(token) ?? NO_NODE;
  }

  submodelOf(node: number): number {
    return this.submodels[this.checked(node)] ?? NO_SUBMODEL;
  }

  depthOf(node: number): number {
    return this.depths[this.checked(node)] ?? 0;
  }

  children(node: number): ReadonlyArray<number> {
    return this.childLists[this.checked(node)] ?? [];
  }

  instances(node: number): Uint32Array {
    const at = this.checked(node);
    return this.order.subarray(this.first[at] ?? 0, this.last[at] ?? 0);
  }

  holderOf(instance: number): number {
    if (!Number.isInteger(instance) || instance < 0 || instance >= this.order.length) {
      throw new RangeError(`part instance ${instance} is outside the ${this.order.length} drawn`);
    }
    return this.holder[instance] ?? NO_NODE;
  }

  holds(node: number, instance: number): boolean {
    for (let at = this.holderOf(instance); at !== NO_NODE; at = this.parentOf(at)) {
      if (at === node) return true;
    }
    return false;
  }

  childHolding(node: number, instance: number): number {
    this.checked(node);
    let child = NO_NODE;
    for (let at = this.holderOf(instance); at !== NO_NODE; at = this.parentOf(at)) {
      if (at === node) return child;
      child = at;
    }
    return NO_NODE;
  }

  path(node: number): ReadonlyArray<number> {
    const chain: number[] = [];
    for (let at = this.checked(node); at !== NO_NODE; at = this.parentOf(at)) chain.push(at);
    return chain.toReversed();
  }
}
