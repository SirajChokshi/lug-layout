import type { ESTree, SourceCode } from "@oxlint/plugins";
import { inTypePosition, propertyName, useOf } from "./binding-uses.ts";
import { NameScopes } from "./name-scopes.ts";
import { GLOBAL_OBJECTS, isDeclaration, isProbe } from "./runtime-code.ts";

const PROTOTYPE_KEYS: ReadonlySet<string> = new Set(["prototype", "__proto__", "constructor"]);
const REFLECTIVE_WRITES: Readonly<Record<string, ReadonlySet<string>>> = {
  Object: new Set([
    "assign",
    "defineProperty",
    "defineProperties",
    "setPrototypeOf",
    "getPrototypeOf",
  ]),
  Reflect: new Set(["set", "defineProperty", "deleteProperty", "setPrototypeOf", "getPrototypeOf"]),
};
const ALL_REFLECTIVE: ReadonlySet<string> = new Set(
  Object.values(REFLECTIVE_WRITES).flatMap((names) => [...names]),
);
const PROTOTYPE_SWAPS: ReadonlySet<string> = new Set(["setPrototypeOf"]);
const PROTOTYPE_GETTERS: ReadonlySet<string> = new Set(["getPrototypeOf"]);
const COMPARISONS: ReadonlySet<string> = new Set(["===", "!==", "==", "!="]);
const HARMLESS_GLOBAL_WRITES: Readonly<Record<string, ReadonlySet<string>>> = {
  process: new Set(["exitCode"]),
};
const IMPORT_BINDINGS: ReadonlySet<string> = new Set([
  "ImportSpecifier",
  "ImportDefaultSpecifier",
  "ImportNamespaceSpecifier",
  "TSImportEqualsDeclaration",
]);
const MAX_ALIAS_DEPTH = 4;
const LEGACY_DEFINERS: ReadonlySet<string> = new Set(["__defineGetter__", "__defineSetter__"]);
const ENVIRONMENT = "env";
const WRAPPER_TYPES: ReadonlySet<string> = new Set([
  "TSNonNullExpression",
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSTypeAssertion",
  "ParenthesizedExpression",
  "ChainExpression",
]);

export const PROTOTYPE_TEXT = /\b(?:prototype|__proto__|getPrototypeOf)\b/;
export const REFLECTION_TEXT = /\b(?:Object|Reflect|process)\b/;
export const LEGACY_DEFINER_TEXT = /__define[GS]etter__/;
export const WRITE_SELECTOR =
  "AssignmentExpression, UpdateExpression, UnaryExpression[operator='delete'], ForInStatement, ForOfStatement";
export const REFLECTIVE_CALL_SELECTOR =
  "CallExpression[callee.type='MemberExpression'][callee.object.name=/^(?:Object|Reflect)$/]";
export const PROTOTYPE_READ_SELECTOR =
  "MemberExpression[property.name=/^(?:prototype|__proto__)$/], MemberExpression[computed=true][property.value=/^(?:prototype|__proto__)$/]";
export const REFLECTION_SELECTOR = "Identifier[name=/^(?:Object|Reflect|process)$/]";
export const PROTOTYPE_GETTER_SELECTOR = "CallExpression[callee.property.name='getPrototypeOf']";
export const GLOBAL_MEMBER_SELECTOR =
  "MemberExpression[object.type='Identifier'][property.name=/^(?:Object|Reflect|process)$/], MemberExpression[object.type='Identifier'][computed=true][property.value=/^(?:Object|Reflect|process)$/]";
export const LEGACY_DEFINER_SELECTOR =
  "MemberExpression[property.name=/^__define[GS]etter__$/], MemberExpression[computed=true]";

function unwrapped(node: ESTree.Node): ESTree.Node {
  switch (node.type) {
    case "TSNonNullExpression":
    case "TSAsExpression":
    case "TSSatisfiesExpression":
    case "TSTypeAssertion":
    case "ParenthesizedExpression":
    case "ChainExpression":
      return unwrapped(node.expression);
    default:
      return node;
  }
}

function patternTargets(node: ESTree.Node): ReadonlyArray<ESTree.Node> {
  switch (node.type) {
    case "ObjectPattern":
      return node.properties.flatMap((property) =>
        patternTargets(property.type === "RestElement" ? property.argument : property.value),
      );
    case "ArrayPattern":
      return node.elements.flatMap((element) => (element === null ? [] : patternTargets(element)));
    case "AssignmentPattern":
      return patternTargets(node.left);
    case "RestElement":
      return patternTargets(node.argument);
    default:
      return [unwrapped(node)];
  }
}

export function writtenTargets(node: ESTree.Node): ReadonlyArray<ESTree.Node> {
  switch (node.type) {
    case "AssignmentExpression":
      return patternTargets(node.left);
    case "UpdateExpression":
      return [unwrapped(node.argument)];
    case "UnaryExpression":
      return node.operator === "delete" ? [unwrapped(node.argument)] : [];
    case "ForInStatement":
    case "ForOfStatement":
      return node.left.type === "VariableDeclaration" ? [] : patternTargets(node.left);
    default:
      return [];
  }
}

function environmentEscapes(env: ESTree.Node): boolean {
  if (env.type !== "MemberExpression") return true;
  if (isProbe(env)) return false;
  const { parent } = env;
  if (parent === null) return true;
  if (parent.type === "MemberExpression" && parent.object === env) return false;
  if (parent.type === "SpreadElement") return false;
  return !(
    parent.type === "VariableDeclarator" &&
    parent.init === env &&
    parent.id.type === "ObjectPattern"
  );
}

export class SelfModification {
  private readonly sourceCode: SourceCode;
  private readonly scopes: NameScopes;
  private readonly writes: Array<ESTree.Node> = [];
  private readonly reflectiveCalls: Array<ESTree.CallExpression> = [];
  private readonly assignedByName = new Map<string, Array<ESTree.AssignmentExpression>>();
  private readonly aliasMemo = new Map<ESTree.Node, boolean>();

  constructor(sourceCode: SourceCode) {
    this.sourceCode = sourceCode;
    this.scopes = new NameScopes(sourceCode);
  }

  recordWrite(node: ESTree.Node): void {
    this.writes.push(node);
    if (node.type === "AssignmentExpression" && node.left.type === "Identifier") {
      const assignments = this.assignedByName.get(node.left.name) ?? [];
      assignments.push(node);
      this.assignedByName.set(node.left.name, assignments);
    }
  }

  recordReflectiveCall(call: ESTree.CallExpression): void {
    this.reflectiveCalls.push(call);
  }

  findings(): ReadonlyArray<ESTree.Node> {
    const written = this.writes.flatMap((node) =>
      writtenTargets(node).filter((target) => this.sharedTarget(target)),
    );
    const reflective = this.reflectiveCalls.filter((call) => this.reflectiveWrite(call));
    return [...written, ...reflective];
  }

  private isGlobal(node: ESTree.Node): boolean {
    return node.type === "Identifier" && this.scopes.binding(node) === null;
  }

  private isReflective(call: ESTree.Node, names: ReadonlySet<string>): boolean {
    if (call.type !== "CallExpression" || call.callee.type !== "MemberExpression") return false;
    const { object, property, computed } = call.callee;
    if (object.type !== "Identifier" || !Object.hasOwn(REFLECTIVE_WRITES, object.name)) {
      return false;
    }
    const name = propertyName(property, computed);
    return name !== null && names.has(name) && this.isGlobal(object);
  }

  private bindingShared(binding: ESTree.Node, name: string): boolean {
    if (IMPORT_BINDINGS.has(binding.type)) return true;
    if (binding.type !== "VariableDeclarator") return false;
    const known = this.aliasMemo.get(binding);
    if (known !== undefined) return known;
    this.aliasMemo.set(binding, false);
    const assigned = (this.assignedByName.get(name) ?? []).flatMap((assignment) =>
      assignment.left.type === "Identifier" && this.scopes.binding(assignment.left) === binding
        ? [assignment.right]
        : [],
    );
    const values = binding.init === null ? assigned : [binding.init, ...assigned];
    const shared = values.some((value) => this.isShared(value));
    this.aliasMemo.set(binding, shared);
    return shared;
  }

  private isShared(node: ESTree.Node): boolean {
    let current = unwrapped(node);
    while (current.type === "MemberExpression") {
      const key = propertyName(current.property, current.computed);
      if (key !== null && PROTOTYPE_KEYS.has(key)) return true;
      current = unwrapped(current.object);
    }
    if (current.type === "CallExpression") return this.isReflective(current, PROTOTYPE_GETTERS);
    if (current.type === "MetaProperty") return true;
    if (current.type !== "Identifier") return false;
    const binding = this.scopes.binding(current);
    return binding === null || this.bindingShared(binding, current.name);
  }

  private harmlessGlobalWrite(target: ESTree.MemberExpression): boolean {
    const { object } = target;
    const key = propertyName(target.property, target.computed);
    return (
      object.type === "Identifier" &&
      key !== null &&
      (HARMLESS_GLOBAL_WRITES[object.name]?.has(key) ?? false) &&
      this.isGlobal(object)
    );
  }

  private sharedTarget(target: ESTree.Node): boolean {
    if (target.type === "Identifier") return this.isGlobal(target);
    if (target.type !== "MemberExpression" || this.harmlessGlobalWrite(target)) return false;
    const key = propertyName(target.property, target.computed);
    return (key !== null && PROTOTYPE_KEYS.has(key)) || this.isShared(target.object);
  }

  private reflectiveWrite(call: ESTree.CallExpression): boolean {
    if (this.isReflective(call, PROTOTYPE_SWAPS)) return true;
    const [target] = call.arguments;
    return (
      target !== undefined &&
      target.type !== "SpreadElement" &&
      this.isReflective(call, ALL_REFLECTIVE) &&
      this.isShared(target)
    );
  }

  prototypeEscapes(node: ESTree.Node): boolean {
    if (inTypePosition(node)) return false;
    if (node.type === "CallExpression" && !this.isReflective(node, PROTOTYPE_GETTERS)) {
      return false;
    }
    return this.escapes(node, 0);
  }

  private escapes(node: ESTree.Node, depth: number): boolean {
    let use: ESTree.Node = node;
    while (use.parent !== null && WRAPPER_TYPES.has(use.parent.type)) use = use.parent;
    const { parent } = use;
    if (parent === null) return true;
    if (parent.type === "MemberExpression" && parent.object === use) return false;
    if (parent.type === "UnaryExpression" && parent.operator === "typeof") return false;
    if (parent.type === "BinaryExpression" && COMPARISONS.has(parent.operator)) return false;
    if (writtenTargets(parent).includes(use)) return false;
    if (
      parent.type === "CallExpression" &&
      parent.arguments[0] === use &&
      this.isReflective(parent, ALL_REFLECTIVE)
    ) {
      return false;
    }
    if (parent.type !== "VariableDeclarator" || parent.init !== use) return true;
    if (parent.id.type !== "Identifier" || depth >= MAX_ALIAS_DEPTH) return true;
    return this.sourceCode
      .getDeclaredVariables(parent)
      .some((variable) =>
        variable.references.some(
          ({ identifier, init }) => !init && this.escapes(identifier, depth + 1),
        ),
      );
  }

  reflectionEscapes(node: ESTree.Node): ReadonlyArray<ESTree.Node> {
    if (
      node.type !== "Identifier" ||
      isDeclaration(node) ||
      inTypePosition(node) ||
      isProbe(node) ||
      !this.isGlobal(node)
    ) {
      return [];
    }
    if (node.name === "process") {
      return useOf(node).flatMap((use) => {
        if (use.kind !== "member") return [];
        return use.name === ENVIRONMENT && environmentEscapes(use.node) ? [use.node] : [];
      });
    }
    const writers = REFLECTIVE_WRITES[node.name] ?? new Set<string>();
    return useOf(node).flatMap((use) => {
      if (use.kind === "opaque") return [use.node];
      if (!writers.has(use.name)) return [];
      const call = use.node.parent;
      return call?.type === "CallExpression" && call.callee === use.node ? [] : [use.node];
    });
  }

  importMetaEscapes(node: ESTree.MetaProperty): boolean {
    const { parent } = node;
    return (
      node.meta.name === "import" &&
      !(parent?.type === "MemberExpression" && parent.object === node && !inTypePosition(node))
    );
  }

  readOffGlobalObject(member: ESTree.MemberExpression): boolean {
    const { object } = member;
    return (
      object.type === "Identifier" &&
      GLOBAL_OBJECTS.has(object.name) &&
      !inTypePosition(member) &&
      this.isGlobal(object)
    );
  }

  legacyDefiner(member: ESTree.MemberExpression): boolean {
    const name = propertyName(member.property, member.computed);
    return name !== null && LEGACY_DEFINERS.has(name);
  }
}
