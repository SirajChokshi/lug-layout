import { defineRule, type ESTree } from "@oxlint/plugins";

type Statement = ESTree.Program["body"][number];

function declaredInterface(statement: Statement): ESTree.TSInterfaceDeclaration | null {
  if (statement.type === "TSInterfaceDeclaration") return statement;
  if (
    (statement.type === "ExportNamedDeclaration" ||
      statement.type === "ExportDefaultDeclaration") &&
    statement.declaration?.type === "TSInterfaceDeclaration"
  ) {
    return statement.declaration;
  }
  return null;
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
    const checkScope = (statements: ReadonlyArray<Statement>): void => {
      const seen = new Set<string>();
      for (const statement of statements) {
        const declared = declaredInterface(statement);
        if (declared === null) continue;
        const { name } = declared.id;
        if (seen.has(name)) {
          context.report({ node: declared.id, messageId: "merged", data: { name } });
        }
        seen.add(name);
      }
    };
    return {
      Program(node) {
        checkScope(node.body);
      },
      TSModuleBlock(node) {
        checkScope(node.body);
      },
      BlockStatement(node) {
        checkScope(node.body);
      },
    };
  },
});
