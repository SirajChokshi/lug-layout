export interface KernelPolicy {
  readonly kernel: ReadonlyArray<string>;
  readonly allowed: ReadonlyArray<string>;
}

export interface PackageFacts {
  readonly workspace: boolean;
  readonly procMacro: boolean;
}

export type GraphViolation =
  | { readonly kind: "missing-kernel"; readonly crate: string }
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

export function kernelViolations(
  policy: KernelPolicy,
  packages: ReadonlyMap<string, PackageFacts>,
  trees: ReadonlyMap<string, ReadonlyArray<string>>,
): GraphViolation[] {
  const permitted = new Set([...policy.kernel, ...policy.allowed]);
  const violations: GraphViolation[] = [];
  for (const crate of policy.kernel) {
    if (packages.get(crate)?.workspace !== true) {
      violations.push({ kind: "missing-kernel", crate });
      continue;
    }
    for (const dependency of trees.get(crate) ?? []) {
      if (dependency === crate) continue;
      const violation = dependencyViolation(crate, dependency, packages.get(dependency), permitted);
      if (violation !== null) violations.push(violation);
    }
  }
  return violations;
}
