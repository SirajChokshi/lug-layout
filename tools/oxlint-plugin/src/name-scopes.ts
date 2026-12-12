import type { ESTree, SourceCode } from "@oxlint/plugins";

type Declarations = ReadonlyMap<string, ESTree.Node>;

const VAR_KEYWORD = /\bvar\b/;
const FUNCTIONS: ReadonlySet<string> = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
]);
const VAR_SCOPES: ReadonlySet<string> = new Set([...FUNCTIONS, "StaticBlock"]);
const BLOCKS: ReadonlySet<string> = new Set(["BlockStatement", "StaticBlock", "TSModuleBlock"]);
const LOOPS: ReadonlySet<string> = new Set(["ForStatement", "ForInStatement", "ForOfStatement"]);
const CLASSES: ReadonlySet<string> = new Set(["ClassDeclaration", "ClassExpression"]);
const SCOPES: ReadonlySet<string> = new Set([
  "Program",
  "CatchClause",
  "SwitchStatement",
  ...FUNCTIONS,
  ...BLOCKS,
  ...LOOPS,
  ...CLASSES,
]);

function patternNames(node: ESTree.Node | null): ReadonlyArray<string> {
  if (node === null) return [];
  switch (node.type) {
    case "Identifier":
      return [node.name];
    case "ObjectPattern":
      return node.properties.flatMap((property) =>
        patternNames(property.type === "RestElement" ? property.argument : property.value),
      );
    case "ArrayPattern":
      return node.elements.flatMap((element) => patternNames(element));
    case "AssignmentPattern":
      return patternNames(node.left);
    case "RestElement":
      return patternNames(node.argument);
    case "TSParameterProperty":
      return patternNames(node.parameter);
    default:
      return [];
  }
}

function named(node: ESTree.Node, id: ESTree.Node | null): ReadonlyArray<[string, ESTree.Node]> {
  return id?.type === "Identifier" ? [[id.name, node]] : [];
}

function declarationsOf(
  statement: ESTree.Node,
  withVar: boolean,
): ReadonlyArray<[string, ESTree.Node]> {
  switch (statement.type) {
    case "VariableDeclaration":
      if (statement.kind === "var" && !withVar) return [];
      return statement.declarations.flatMap((declarator) =>
        patternNames(declarator.id).map((name): [string, ESTree.Node] => [name, declarator]),
      );
    case "FunctionDeclaration":
    case "ClassDeclaration":
    case "TSEnumDeclaration":
    case "TSModuleDeclaration":
    case "TSImportEqualsDeclaration":
      return named(statement, statement.id);
    case "ImportDeclaration":
      return statement.specifiers.map((specifier): [string, ESTree.Node] => [
        specifier.local.name,
        specifier,
      ]);
    case "ExportNamedDeclaration":
      return statement.declaration === null ? [] : declarationsOf(statement.declaration, withVar);
    case "ExportDefaultDeclaration":
      return statement.declaration.type === "FunctionDeclaration" ||
        statement.declaration.type === "ClassDeclaration"
        ? named(statement.declaration, statement.declaration.id)
        : [];
    default:
      return [];
  }
}

export class NameScopes {
  private readonly memo = new Map<ESTree.Node, Declarations>();
  private readonly sourceCode: SourceCode;
  private readonly hasVar: boolean;

  constructor(sourceCode: SourceCode) {
    this.sourceCode = sourceCode;
    this.hasVar = VAR_KEYWORD.test(sourceCode.text);
  }

  binding(identifier: ESTree.Node & { readonly name: string }): ESTree.Node | null {
    for (let node = identifier.parent; node !== null; node = node.parent) {
      if (!SCOPES.has(node.type)) continue;
      const found = this.declarations(node).get(identifier.name);
      if (found !== undefined) return found;
    }
    return null;
  }

  private declarations(scope: ESTree.Node): Declarations {
    const known = this.memo.get(scope);
    if (known !== undefined) return known;
    const found = new Map(this.declared(scope));
    this.memo.set(scope, found);
    return found;
  }

  private declared(scope: ESTree.Node): ReadonlyArray<[string, ESTree.Node]> {
    switch (scope.type) {
      case "Program":
        return [
          ...scope.body.flatMap((statement) => declarationsOf(statement, true)),
          ...this.hoisted(scope),
        ];
      case "BlockStatement":
      case "StaticBlock":
      case "TSModuleBlock": {
        const own = scope.body.flatMap((statement) => declarationsOf(statement, false));
        return scope.type === "StaticBlock" ? [...own, ...this.hoisted(scope)] : own;
      }
      case "FunctionDeclaration":
      case "FunctionExpression":
      case "ArrowFunctionExpression":
        return [
          ...scope.params.flatMap((param) =>
            patternNames(param).map((name): [string, ESTree.Node] => [name, param]),
          ),
          ...(scope.type === "FunctionExpression" ? named(scope, scope.id) : []),
          ...this.hoisted(scope),
        ];
      case "ForStatement":
        return scope.init?.type === "VariableDeclaration" ? declarationsOf(scope.init, false) : [];
      case "ForInStatement":
      case "ForOfStatement":
        return scope.left.type === "VariableDeclaration" ? declarationsOf(scope.left, false) : [];
      case "CatchClause":
        return patternNames(scope.param).map((name): [string, ESTree.Node] => [name, scope]);
      case "SwitchStatement":
        return scope.cases.flatMap((switchCase) =>
          switchCase.consequent.flatMap((statement) => declarationsOf(statement, false)),
        );
      case "ClassDeclaration":
      case "ClassExpression":
        return named(scope, scope.id);
      default:
        return [];
    }
  }

  private hoisted(scope: ESTree.Node): ReadonlyArray<[string, ESTree.Node]> {
    if (!this.hasVar) return [];
    const found: Array<[string, ESTree.Node]> = [];
    const visit = (node: ESTree.Node): void => {
      if (node !== scope && VAR_SCOPES.has(node.type)) return;
      if (node.type === "VariableDeclaration" && node.kind === "var") {
        found.push(...declarationsOf(node, true));
      }
      for (const key of this.sourceCode.visitorKeys[node.type] ?? []) {
        const child: unknown = Reflect.get(node, key);
        for (const item of Array.isArray(child) ? child : [child]) {
          if (isNode(item)) visit(item);
        }
      }
    };
    visit(scope);
    return found;
  }
}

function isNode(value: unknown): value is ESTree.Node {
  return typeof value === "object" && value !== null && "type" in value;
}
