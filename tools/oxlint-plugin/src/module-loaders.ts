import type { ESTree, SourceCode } from "@oxlint/plugins";
import { propertyName, staticString } from "./binding-uses.ts";
import { CHILD_PROCESS_BUILTIN } from "./child-processes.ts";
import { importedName } from "./repo-modules.ts";
import { isProbe } from "./runtime-code.ts";

const NODE_MODULE = /^(?:node:)?module$/;
const CREATE_REQUIRE = "createRequire";
const GET_BUILTIN_MODULE = "getBuiltinModule";
const PATH_ONLY = "resolve";
const HARMLESS_EXPORTS: ReadonlySet<string> = new Set([
  CREATE_REQUIRE,
  "isBuiltin",
  "builtinModules",
]);
export const ALLOWED_BUILTINS: ReadonlySet<string> = new Set([
  "path",
  "fs",
  "fs/promises",
  "crypto",
  "url",
  "child_process",
  "zlib",
  "util",
  "os",
  "timers/promises",
  "v8",
  "module",
]);
export const REQUIRE_SELECTOR = 'Identifier[name="require"]';
export const LOADER_TEXT =
  /\b(?:require|createRequire|getBuiltinModule)\b|["'](?:node:)?module["']/;

export type LoaderUse =
  | { readonly kind: "load"; readonly node: ESTree.CallExpression }
  | { readonly kind: "handOff"; readonly node: ESTree.Node };

export function isNodeModule(specifier: string): boolean {
  return NODE_MODULE.test(specifier);
}

function readsOf(sourceCode: SourceCode, declaration: ESTree.Node): ReadonlyArray<ESTree.Node> {
  return sourceCode
    .getDeclaredVariables(declaration)
    .flatMap((variable) => variable.references.filter((reference) => !reference.init))
    .map(({ identifier }) => identifier);
}

function boundName(declarator: ESTree.Node | null, node: ESTree.Node): ESTree.Node | null {
  if (declarator?.type !== "VariableDeclarator" || declarator.init !== node) return null;
  if (declarator.parent?.parent?.type === "ExportNamedDeclaration") return null;
  return declarator.id.type === "Identifier" ? declarator : null;
}

export function requireUses(sourceCode: SourceCode, node: ESTree.Node): ReadonlyArray<LoaderUse> {
  const { parent } = node;
  if (parent === null || isProbe(node)) return [];
  if (parent.type === "CallExpression" && parent.callee === node)
    return [{ kind: "load", node: parent }];
  if (parent.type === "MemberExpression" && parent.object === node) {
    return propertyName(parent.property, parent.computed) === PATH_ONLY
      ? []
      : [{ kind: "handOff", node: parent }];
  }
  const declarator = boundName(parent, node);
  if (declarator === null) return [{ kind: "handOff", node }];
  return readsOf(sourceCode, declarator).flatMap((read) => requireUses(sourceCode, read));
}

export function createRequireUses(
  sourceCode: SourceCode,
  node: ESTree.Node,
): ReadonlyArray<LoaderUse> {
  const { parent } = node;
  if (parent === null || isProbe(node)) return [];
  if (parent.type === "CallExpression" && parent.callee === node) {
    return requireUses(sourceCode, parent);
  }
  const declarator = boundName(parent, node);
  if (declarator === null) return [{ kind: "handOff", node }];
  return readsOf(sourceCode, declarator).flatMap((read) => createRequireUses(sourceCode, read));
}

export function nodeModuleImportUses(
  sourceCode: SourceCode,
  node: ESTree.ImportDeclaration,
): ReadonlyArray<LoaderUse> {
  if (node.importKind === "type" || !isNodeModule(node.source.value)) return [];
  return node.specifiers.flatMap((specifier): ReadonlyArray<LoaderUse> => {
    if (specifier.type !== "ImportSpecifier") return [{ kind: "handOff", node: specifier }];
    if (specifier.importKind === "type") return [];
    const name = importedName(specifier.imported);
    if (!HARMLESS_EXPORTS.has(name)) return [{ kind: "handOff", node: specifier }];
    if (name !== CREATE_REQUIRE) return [];
    return readsOf(sourceCode, specifier).flatMap((read) => createRequireUses(sourceCode, read));
  });
}

export function isCreateRequireRead(node: ESTree.MemberExpression): boolean {
  return propertyName(node.property, node.computed) === CREATE_REQUIRE;
}

export function reachesBuiltinLoader(node: ESTree.CallExpression): boolean {
  const { callee } = node;
  const name =
    callee.type === "Identifier"
      ? callee.name
      : callee.type === "MemberExpression"
        ? propertyName(callee.property, callee.computed)
        : null;
  if (name !== GET_BUILTIN_MODULE) return false;
  const [first] = node.arguments;
  const specifier = first === undefined ? null : staticString(first);
  if (specifier === null || isNodeModule(specifier)) return true;
  const builtin = specifier.replace(/^node:/, "");
  return builtin === CHILD_PROCESS_BUILTIN || !ALLOWED_BUILTINS.has(builtin);
}
