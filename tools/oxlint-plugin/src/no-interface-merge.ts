import { defineRule, type ESTree } from "@oxlint/plugins";

const DECLARATION_FILE = /\.d\.[cm]?ts$/u;

type ModuleName = ESTree.TSModuleDeclaration["id"];

function nameParts(id: ModuleName | ESTree.TSQualifiedName["left"]): string {
  if (id.type === "TSQualifiedName") return `${nameParts(id.left)}/${id.right.name}`;
  if (id.type === "Identifier") return id.name;
  if (id.type === "Literal") return id.value;
  return "this";
}

function exportedFrom(node: ESTree.Node): ESTree.Node | null {
  const { parent } = node;
  return parent?.type === "ExportNamedDeclaration" || parent?.type === "ExportDefaultDeclaration"
    ? parent
    : null;
}

export const noInterfaceMerge = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow two interfaces of the same name in one scope, which TypeScript merges.",
    },
    messages: {
      merged:
        "Interface '{{name}}' is already declared in this scope, so TypeScript merges the two into one type. Give each shape its own name, or declare it once.",
    },
    schema: [],
  },
  create(context) {
    const declarationFile = DECLARATION_FILE.test(context.filename);
    const declared = new Map<string, Set<string>>();

    const ambient = (node: ESTree.Node): boolean => {
      for (let at: ESTree.Node | null = node; at !== null; at = at.parent) {
        if (at.type === "TSModuleDeclaration" && at.declare) return true;
      }
      return declarationFile;
    };

    const scopeOf = (member: ESTree.Node, exported: boolean): string | null => {
      const container = member.parent;
      if (container === null) return null;
      switch (container.type) {
        case "Program":
          return "file";
        case "BlockStatement":
        case "StaticBlock":
          return `block:${container.start}`;
        case "SwitchCase":
          return `switch:${container.parent.start}`;
        case "TSModuleBlock":
          return moduleBlockScope(container, exported);
        default:
          return null;
      }
    };

    const moduleBlockScope = (block: ESTree.TSModuleBlock, exported: boolean): string | null => {
      const declaration = block.parent;
      if (declaration.type !== "TSModuleDeclaration") return null;
      if (declaration.kind === "global") return "global";
      if (declaration.id.type === "Literal") return `ambient-module:${declaration.id.value}`;
      if (!exported && !ambient(declaration)) return `local:${block.start}`;
      return namespaceScope(declaration);
    };

    const namespaceScope = (declaration: ESTree.TSModuleDeclaration): string | null => {
      const holder = exportedFrom(declaration) ?? declaration;
      const outer = scopeOf(holder, holder !== declaration);
      return outer === null ? null : `${outer}/${nameParts(declaration.id)}`;
    };

    return {
      TSInterfaceDeclaration(node) {
        const holder = exportedFrom(node) ?? node;
        const scope = scopeOf(holder, holder !== node);
        if (scope === null) return;
        const names = declared.get(scope) ?? new Set<string>();
        const { name } = node.id;
        if (names.has(name)) {
          context.report({ node: node.id, messageId: "merged", data: { name } });
        }
        names.add(name);
        declared.set(scope, names);
      },
    };
  },
});
