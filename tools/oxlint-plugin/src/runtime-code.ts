import type { ESTree, Scope, SourceCode } from "@oxlint/plugins";
import { inTypePosition, propertyName, staticString, useOf } from "./binding-uses.ts";

export const GLOBAL_OBJECTS: ReadonlySet<string> = new Set([
  "globalThis",
  "self",
  "window",
  "frames",
  "parent",
  "top",
  "opener",
]);
const CODE_FROM_STRINGS: ReadonlySet<string> = new Set(["eval", "Function"]);
const STRING_TIMERS: ReadonlySet<string> = new Set(["setTimeout", "setInterval"]);
const FUNCTION_CONSTRUCTOR = "constructor";
const PROCESS = "process";
const NODE_GLOBALS: ReadonlySet<string> = new Set([PROCESS]);
const selectorFor = (names: ReadonlyArray<string>): string =>
  `Identifier[name=/^(?:${names.join("|")})$/]`;
export const RUNTIME_GLOBAL_SELECTOR = selectorFor([...CODE_FROM_STRINGS, ...GLOBAL_OBJECTS]);
export const RATCHET_GLOBAL_SELECTOR = selectorFor([
  ...CODE_FROM_STRINGS,
  ...GLOBAL_OBJECTS,
  ...NODE_GLOBALS,
]);
export const STRING_RUNNER_TEXT = /\b(?:setTimeout|setInterval|constructor)\b/;
const DECLARING_PARENTS: ReadonlySet<string> = new Set([
  "CatchClause",
  "RestElement",
  "ArrayPattern",
  "LabeledStatement",
  "BreakStatement",
  "ContinueStatement",
  "ImportSpecifier",
  "ImportDefaultSpecifier",
  "ImportNamespaceSpecifier",
]);

export function resolvesToGlobal(
  sourceCode: SourceCode,
  node: ESTree.Node & { readonly name: string },
): boolean {
  for (let scope: Scope | null = sourceCode.getScope(node); scope !== null; scope = scope.upper) {
    if (scope.set.has(node.name)) return scope.type === "global";
  }
  return true;
}

export function isDeclaration(node: ESTree.Node): boolean {
  const { parent } = node;
  if (parent === null) return true;
  if (parent.type === "MemberExpression") return parent.property === node && !parent.computed;
  if (parent.type === "Property") {
    if (parent.key === node && !parent.computed && parent.value !== node) return true;
    return parent.value === node && parent.parent?.type === "ObjectPattern";
  }
  if (parent.type === "VariableDeclarator") return parent.id === node;
  if (parent.type === "AssignmentPattern") return parent.left === node;
  if (parent.type === "MethodDefinition" || parent.type === "PropertyDefinition") {
    return parent.key === node && !parent.computed;
  }
  if (parent.type === "ClassDeclaration" || parent.type === "ClassExpression") {
    return parent.id === node;
  }
  if (
    parent.type === "FunctionDeclaration" ||
    parent.type === "FunctionExpression" ||
    parent.type === "ArrowFunctionExpression"
  ) {
    return parent.id === node || parent.params.some((param) => param === node);
  }
  if (parent.type === "ExportSpecifier") return parent.exported === node && parent.local !== node;
  return DECLARING_PARENTS.has(parent.type);
}
const URL_SPECIFIER = /^(?!node:)[a-z][a-z\d+.-]*:/i;
const WASM_SPECIFIER = /\.wasm(?:[?#]|$)/;

export function isProbe(node: ESTree.Node): boolean {
  const { parent } = node;
  if (parent === null) return false;
  if (parent.type === "UnaryExpression") return parent.operator === "typeof";
  return (
    parent.type === "BinaryExpression" &&
    (parent.operator === "instanceof" || parent.operator === "in") &&
    parent.right === node
  );
}

export function runsString(node: ESTree.CallExpression | ESTree.NewExpression): boolean {
  const [first] = node.arguments;
  if (first === undefined) return false;
  const { callee } = node;
  const name =
    callee.type === "Identifier"
      ? callee.name
      : callee.type === "MemberExpression"
        ? propertyName(callee.property, callee.computed)
        : null;
  if (name === FUNCTION_CONSTRUCTOR) return true;
  const literal = first.type === "TemplateLiteral" || staticString(first) !== null;
  return literal && name !== null && STRING_TIMERS.has(name);
}

export function isUrlSpecifier(specifier: string): boolean {
  return URL_SPECIFIER.test(specifier);
}

export function isWasmSpecifier(specifier: string): boolean {
  return WASM_SPECIFIER.test(specifier);
}

const REFLECTION: ReadonlySet<string> = new Set(["Reflect", "Object"]);

function passedToOwnFunction(node: ESTree.Node): boolean {
  const { parent } = node;
  if (parent?.type !== "CallExpression" && parent?.type !== "NewExpression") return false;
  if (!parent.arguments.some((argument) => argument === node)) return false;
  const { callee } = parent;
  return !(
    callee.type === "MemberExpression" &&
    callee.object.type === "Identifier" &&
    REFLECTION.has(callee.object.name)
  );
}

export type RuntimeFinding =
  | { readonly kind: "code"; readonly node: ESTree.Node }
  | { readonly kind: "handOff"; readonly node: ESTree.Node }
  | { readonly kind: "processMember"; readonly node: ESTree.Node };

const KILL = "kill";
const EXISTENCE_SIGNAL = 0;
const PROCESS_MEMBERS: ReadonlySet<string> = new Set([
  "argv",
  "env",
  "exitCode",
  "stdout",
  "stderr",
  "pid",
  "execArgv",
  "kill",
]);

function checksExistence(member: ESTree.Node): boolean {
  const call = member.parent;
  if (member.type !== "MemberExpression" || call?.type !== "CallExpression") return false;
  const [target, signal] = call.arguments;
  return (
    call.callee === member &&
    call.arguments.length === 2 &&
    target?.type !== "SpreadElement" &&
    signal?.type === "Literal" &&
    signal.value === EXISTENCE_SIGNAL
  );
}

function findingsOf(
  node: ESTree.Node & { readonly name: string },
  allowOwnFunctionArguments: boolean,
): ReadonlyArray<RuntimeFinding> {
  if (CODE_FROM_STRINGS.has(node.name)) return [{ kind: "code", node }];
  if (allowOwnFunctionArguments && node.name !== PROCESS && passedToOwnFunction(node)) return [];
  return useOf(node).flatMap((use): ReadonlyArray<RuntimeFinding> => {
    if (use.kind === "opaque" || GLOBAL_OBJECTS.has(use.name))
      return [{ kind: "handOff", node: use.node }];
    if (node.name === PROCESS && !PROCESS_MEMBERS.has(use.name)) {
      return [{ kind: "processMember", node: use.node }];
    }
    if (node.name === PROCESS && use.name === KILL && !checksExistence(use.node)) {
      return [{ kind: "processMember", node: use.node }];
    }
    return CODE_FROM_STRINGS.has(use.name) ? [{ kind: "code", node: use.node }] : [];
  });
}

export function runtimeGlobalFindings(
  sourceCode: SourceCode,
  node: ESTree.Node,
  allowOwnFunctionArguments: boolean,
): ReadonlyArray<RuntimeFinding> {
  if (node.type !== "Identifier" || isDeclaration(node) || inTypePosition(node) || isProbe(node)) {
    return [];
  }
  const findings = findingsOf(node, allowOwnFunctionArguments);
  return findings.length > 0 && resolvesToGlobal(sourceCode, node) ? findings : [];
}
