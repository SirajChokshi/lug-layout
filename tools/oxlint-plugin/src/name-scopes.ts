import type { ESTree, Scope, SourceCode } from "@oxlint/plugins";

const TYPE_DECLARATIONS: ReadonlySet<string> = new Set([
  "TSInterfaceDeclaration",
  "TSTypeAliasDeclaration",
  "TSTypeParameter",
  "TSMappedType",
]);

export function bindingOf(
  sourceCode: SourceCode,
  identifier: ESTree.Node & { readonly name: string },
): ESTree.Node | null {
  let scope: Scope | null = sourceCode.getScope(identifier);
  for (; scope !== null; scope = scope.upper) {
    const found = scope.set
      .get(identifier.name)
      ?.defs.find(({ node }) => !TYPE_DECLARATIONS.has(node.type));
    if (found !== undefined) return found.node;
  }
  return null;
}
