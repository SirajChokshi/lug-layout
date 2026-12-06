export interface KernelPolicy {
  readonly kernel: ReadonlyArray<string>;
  readonly other: ReadonlyArray<string>;
  readonly allowed: ReadonlyArray<string>;
}

export interface PackageFacts {
  readonly workspace: boolean;
  readonly procMacro: boolean;
}

export interface CrateGraph {
  readonly members: ReadonlyArray<string>;
  readonly packages: ReadonlyMap<string, PackageFacts>;
  readonly trees: ReadonlyMap<string, ReadonlyArray<string>>;
}

export type PolicyList = "kernel" | "other";

export type GraphViolation =
  | { readonly kind: "unclassified"; readonly crate: string }
  | { readonly kind: "classified-twice"; readonly crate: string }
  | { readonly kind: "missing"; readonly crate: string; readonly list: PolicyList }
  | { readonly kind: "proc-macro"; readonly crate: string; readonly dependency: string }
  | { readonly kind: "app-crate"; readonly crate: string; readonly dependency: string }
  | { readonly kind: "unlisted"; readonly crate: string; readonly dependency: string };

const TREE_PACKAGE = /^(\S+) v\S+/u;

export function treePackages(output: string): ReadonlyArray<string> {
  const names = new Set<string>();
  for (const line of output.split("\n")) {
    const name = TREE_PACKAGE.exec(line.trim())?.[1];
    if (name !== undefined) names.add(name);
  }
  return [...names];
}

function classificationViolations(
  policy: KernelPolicy,
  members: ReadonlyArray<string>,
): GraphViolation[] {
  const kernel = new Set(policy.kernel);
  const other = new Set(policy.other);
  const present = new Set(members);
  const violations: GraphViolation[] = [];
  for (const crate of members) {
    if (kernel.has(crate) && other.has(crate)) violations.push({ kind: "classified-twice", crate });
    else if (!kernel.has(crate) && !other.has(crate))
      violations.push({ kind: "unclassified", crate });
  }
  const lists: ReadonlyArray<[PolicyList, ReadonlyArray<string>]> = [
    ["kernel", policy.kernel],
    ["other", policy.other],
  ];
  for (const [list, crates] of lists) {
    for (const crate of crates) {
      if (!present.has(crate)) violations.push({ kind: "missing", crate, list });
    }
  }
  return violations;
}

function dependencyViolation(
  crate: string,
  dependency: string,
  facts: PackageFacts | undefined,
  permitted: ReadonlySet<string>,
): GraphViolation | null {
  if (facts?.procMacro === true) return { kind: "proc-macro", crate, dependency };
  if (permitted.has(dependency)) return null;
  if (facts?.workspace === true) return { kind: "app-crate", crate, dependency };
  return { kind: "unlisted", crate, dependency };
}

export function kernelViolations(policy: KernelPolicy, graph: CrateGraph): GraphViolation[] {
  const permitted = new Set([...policy.kernel, ...policy.allowed]);
  const present = new Set(graph.members);
  const violations = classificationViolations(policy, graph.members);
  for (const crate of policy.kernel) {
    if (!present.has(crate)) continue;
    for (const dependency of graph.trees.get(crate) ?? []) {
      if (dependency === crate) continue;
      const violation = dependencyViolation(
        crate,
        dependency,
        graph.packages.get(dependency),
        permitted,
      );
      if (violation !== null) violations.push(violation);
    }
  }
  return violations;
}
