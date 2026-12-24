import type { ESTree, SourceCode } from "@oxlint/plugins";
import { namespaceOf } from "./repo-modules.ts";

export type BindingUse =
  | { readonly kind: "member"; readonly name: string; readonly node: ESTree.Node }
  | { readonly kind: "opaque"; readonly node: ESTree.Node };

export function staticString(node: ESTree.Node): string | null {
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  if (node.type === "TemplateLiteral" && node.expressions.length === 0) {
    return node.quasis[0]?.value.cooked ?? null;
  }
  return null;
}

export function propertyName(property: ESTree.Node, computed: boolean): string | null {
  if (!computed) return property.type === "Identifier" ? property.name : null;
  return staticString(property);
}

export function calleeName(callee: ESTree.Node): string | null {
  if (callee.type === "Identifier") return callee.name;
  return callee.type === "MemberExpression" ? propertyName(callee.property, callee.computed) : null;
}

function destructured(pattern: ESTree.ObjectPattern): ReadonlyArray<BindingUse> {
  return pattern.properties.map((property): BindingUse => {
    const name =
      property.type === "Property" ? propertyName(property.key, property.computed) : null;
    return name === null
      ? { kind: "opaque", node: property }
      : { kind: "member", name, node: property };
  });
}

const VALUE_WRAPPERS = new Set([
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSNonNullExpression",
  "TSTypeAssertion",
  "TSInstantiationExpression",
  "TSExportAssignment",
]);

export function inTypePosition(node: ESTree.Node): boolean {
  const { parent } = node;
  return parent !== null && parent.type.startsWith("TS") && !VALUE_WRAPPERS.has(parent.type);
}

export function useOf(node: ESTree.Node): ReadonlyArray<BindingUse> {
  const { parent } = node;
  if (parent === null) return [{ kind: "opaque", node }];
  if (inTypePosition(node)) return [];
  if (parent.type === "MemberExpression" && parent.object === node) {
    const name = propertyName(parent.property, parent.computed);
    return [
      name === null ? { kind: "opaque", node: parent } : { kind: "member", name, node: parent },
    ];
  }
  if (
    parent.type === "VariableDeclarator" &&
    parent.init === node &&
    parent.id.type === "ObjectPattern"
  ) {
    return destructured(parent.id);
  }
  return [{ kind: "opaque", node }];
}

export function bindingUses(
  sourceCode: SourceCode,
  specifier: ESTree.ImportDeclarationSpecifier,
): ReadonlyArray<BindingUse> {
  return sourceCode
    .getDeclaredVariables(specifier)
    .flatMap((variable) => variable.references.flatMap((reference) => useOf(reference.identifier)));
}

export interface NamespaceVisitor {
  readonly descend: (module: string) => boolean;
  readonly member: (module: string, name: string, node: ESTree.Node) => void;
  readonly whole: (module: string, node: ESTree.Node) => void;
}

export function walkNamespace(
  root: string,
  uses: ReadonlyArray<BindingUse>,
  module: string,
  visitor: NamespaceVisitor,
): void {
  for (const use of uses) {
    if (use.kind === "opaque") {
      visitor.whole(module, use.node);
      continue;
    }
    const inner = namespaceOf(root, module, use.name);
    if (inner !== null && visitor.descend(inner)) {
      walkNamespace(root, useOf(use.node), inner, visitor);
    } else {
      visitor.member(module, use.name, use.node);
    }
  }
}

export function isImportMetaMember(node: ESTree.Node, name: string): boolean {
  return (
    node.type === "MemberExpression" &&
    node.object.type === "MetaProperty" &&
    node.object.meta.name === "import" &&
    propertyName(node.property, node.computed) === name
  );
}
