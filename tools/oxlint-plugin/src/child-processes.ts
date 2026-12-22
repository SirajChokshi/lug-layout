import type { ESTree, Scope, SourceCode, Variable } from "@oxlint/plugins";
import { existsSync, readdirSync } from "node:fs";
import { join, posix } from "node:path";
import { isImportMetaMember, propertyName, staticString, useOf } from "./binding-uses.ts";
import { isFalse, manifestTables, stringArray, stringValue } from "./cargo-manifest.ts";
import { FileMemo, importedName } from "./repo-modules.ts";
import { isProbe, resolvesToGlobal } from "./runtime-code.ts";

type Program = "cargo" | "git" | "native";

interface Proof {
  readonly sourceCode: SourceCode;
  readonly root: string;
  readonly file: string;
}

const CHILD_PROCESS = /^(?:node:)?child_process$/;
const RUNNERS: ReadonlySet<string> = new Set(["spawn", "spawnSync", "execFile", "execFileSync"]);
const PROGRAMS: Readonly<Record<string, Program>> = { cargo: "cargo", git: "git" };
const REPO_SCRIPTS: Readonly<Record<string, Program>> = { "tools/cargo-reproducible.sh": "cargo" };
const BUILT_BINARY = /^target\/(?:release|debug)\/([\w.-]+)$/;
const PATH_MODULE = /^(?:node:)?path$/;
const PATH_JOINS: ReadonlySet<string> = new Set(["join", "resolve"]);
const READ_ONLY_METHODS: ReadonlySet<string> = new Set([
  "join",
  "slice",
  "includes",
  "at",
  "indexOf",
]);
const CARGO_MANIFEST = "Cargo.toml";
const RUST_FILE = /\.rs$/;
const WORKSPACE_TABLE = "workspace";
const PACKAGE_TABLE = "package";
const BIN_TABLE = "bin";
const MEMBERS_KEY = "members";
const NAME_KEY = "name";
const AUTOBINS_KEY = "autobins";
const CARGO_SUBCOMMANDS: ReadonlySet<string> = new Set(["build", "run"]);
const CARGO_SWITCHES: ReadonlySet<string> = new Set(["--release", "--quiet", "-q", "--locked"]);
const CARGO_VALUED: ReadonlySet<string> = new Set(["-p", "--package", "--bin", "--target"]);
const GIT_SUBCOMMANDS: ReadonlySet<string> = new Set([
  "ls-files",
  "show",
  "cat-file",
  "merge-base",
  "rev-parse",
]);
const GIT_COMMAND_RUNNERS =
  /^(?:-c|--config-env|-C|--git-dir|--work-tree|--exec-path|--upload-pack|--receive-pack|--exec|--ext-diff|--textconv|--filters)(?:=|$)|ext::/;
const NO_TEXTCONV = "--no-textconv";
const GIT_SHOW = "show";
const CWD = "cwd";
const REPO_ROOT_PATH = ".";
const READABLE_OPTIONS: ReadonlySet<string> = new Set([
  "cwd",
  "stdio",
  "encoding",
  "input",
  "maxBuffer",
  "timeout",
]);
const ARGUMENTS_END = "--";
const MAX_ALTERNATIVES = 64;
const MAX_DEPTH = 4;
const MAX_PATH_DEPTH = 16;
const URL_MODULE = /^(?:node:)?url$/;
const RELATIVE_URL = /^(?!\/)(?!.*\/\/)[\w./-]+$/;
const TRAILING_SLASH = /\/$/;
export const CHILD_PROCESS_TEXT = /\bchild_process\b/;
export const CHILD_PROCESS_BUILTIN = "child_process";

type Element =
  | { readonly kind: "literal"; readonly text: string }
  | { readonly kind: "computed" }
  | { readonly kind: "unknown" };

const COMPUTED: Element = { kind: "computed" };
const UNKNOWN: Element = { kind: "unknown" };
const NO_BINDINGS: ReadonlyMap<Variable, ESTree.Node> = new Map();

function isNode(value: unknown): value is ESTree.Node {
  return (
    typeof value === "object" && value !== null && "type" in value && typeof value.type === "string"
  );
}

const cargoManifests = new FileMemo(manifestTables);

function binaryFiles(binDir: string): ReadonlyArray<string> {
  if (!existsSync(binDir)) return [];
  return readdirSync(binDir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isFile() && RUST_FILE.test(entry.name)) return [entry.name.replace(RUST_FILE, "")];
    return entry.isDirectory() && existsSync(join(binDir, entry.name, "main.rs"))
      ? [entry.name]
      : [];
  });
}

function crateBinaries(root: string, crate: string): ReadonlyArray<string> {
  const tables = cargoManifests.get(join(root, crate, CARGO_MANIFEST)) ?? [];
  const named = tables
    .filter((table) => table.array && table.name === BIN_TABLE)
    .flatMap((table) => stringValue(table, NAME_KEY) ?? []);
  const crateTable = tables.find((table) => !table.array && table.name === PACKAGE_TABLE);
  if (crateTable === undefined || isFalse(crateTable, AUTOBINS_KEY)) return named;
  const packageName = existsSync(join(root, crate, "src", "main.rs"))
    ? stringValue(crateTable, NAME_KEY)
    : null;
  return [
    ...named,
    ...binaryFiles(join(root, crate, "src", "bin")),
    ...(packageName === null ? [] : [packageName]),
  ];
}

function workspaceBinaries(root: string): ReadonlySet<string> {
  const tables = cargoManifests.get(join(root, CARGO_MANIFEST)) ?? [];
  const workspace = tables.find((table) => !table.array && table.name === WORKSPACE_TABLE);
  const crates = workspace === undefined ? [] : stringArray(workspace, MEMBERS_KEY);
  return new Set(crates.flatMap((crate) => crateBinaries(root, crate)));
}

function importedFrom(variable: Variable | null, module: RegExp): ESTree.Node | null {
  const [definition] = variable?.defs ?? [];
  if (variable?.defs.length !== 1 || definition?.type !== "ImportBinding") return null;
  const declaration = definition.parent;
  if (declaration?.type !== "ImportDeclaration" || !module.test(declaration.source.value))
    return null;
  return definition.node;
}

function isPathJoin(sourceCode: SourceCode, callee: ESTree.Node): boolean {
  if (callee.type === "Identifier") {
    const specifier = importedFrom(variableOf(sourceCode, callee), PATH_MODULE);
    return (
      specifier?.type === "ImportSpecifier" && PATH_JOINS.has(importedName(specifier.imported))
    );
  }
  if (callee.type !== "MemberExpression" || callee.object.type !== "Identifier") return false;
  const name = propertyName(callee.property, callee.computed);
  const specifier = importedFrom(variableOf(sourceCode, callee.object), PATH_MODULE);
  return name !== null && PATH_JOINS.has(name) && specifier?.type === "ImportNamespaceSpecifier";
}

function isRunnerCallee(sourceCode: SourceCode, callee: ESTree.Node): boolean {
  if (callee.type === "Identifier") {
    const specifier = importedFrom(variableOf(sourceCode, callee), CHILD_PROCESS);
    return specifier?.type === "ImportSpecifier" && RUNNERS.has(importedName(specifier.imported));
  }
  if (callee.type !== "MemberExpression" || callee.object.type !== "Identifier") return false;
  const name = propertyName(callee.property, callee.computed);
  const specifier = importedFrom(variableOf(sourceCode, callee.object), CHILD_PROCESS);
  return name !== null && RUNNERS.has(name) && specifier?.type === "ImportNamespaceSpecifier";
}

function passedUnmutated(
  sourceCode: SourceCode,
  call: ESTree.CallExpression,
  node: ESTree.Node,
  depth: number,
): boolean {
  if (isRunnerCallee(sourceCode, call.callee)) return true;
  if (call.callee.type !== "Identifier" || depth > MAX_DEPTH) return false;
  const variable = variableOf(sourceCode, call.callee);
  const fn = variable === null ? null : localFunction(variable);
  const param = fn?.params[call.arguments.findIndex((argument) => argument === node)];
  if (param?.type !== "Identifier") return false;
  const parameter = variableOf(sourceCode, param);
  return parameter !== null && unmutated(sourceCode, parameter, depth + 1);
}

function readOnlyUse(sourceCode: SourceCode, node: ESTree.Node, depth: number): boolean {
  const { parent } = node;
  if (parent === null) return false;
  if (parent.type === "SpreadElement" || parent.type === "TemplateLiteral") return true;
  if (parent.type === "MemberExpression" && parent.object === node) {
    const name = propertyName(parent.property, parent.computed);
    const call = parent.parent;
    return (
      name !== null &&
      READ_ONLY_METHODS.has(name) &&
      call?.type === "CallExpression" &&
      call.callee === parent
    );
  }
  if (parent.type !== "CallExpression" || !parent.arguments.some((argument) => argument === node)) {
    return false;
  }
  return passedUnmutated(sourceCode, parent, node, depth);
}

function isExported(variable: Variable): boolean {
  return variable.defs.some(
    ({ node, parent }) =>
      parent?.parent?.type === "ExportNamedDeclaration" ||
      node.parent?.type === "ExportNamedDeclaration" ||
      node.parent?.type === "ExportDefaultDeclaration",
  );
}

function unmutated(sourceCode: SourceCode, variable: Variable, depth = 0): boolean {
  if (isExported(variable)) return false;
  return variable.references
    .filter((reference) => !reference.init)
    .every(({ identifier }) => readOnlyUse(sourceCode, identifier, depth));
}

function variableOf(
  sourceCode: SourceCode,
  node: ESTree.Node & { readonly name: string },
): Variable | null {
  for (let scope: Scope | null = sourceCode.getScope(node); scope !== null; scope = scope.upper) {
    const variable = scope.set.get(node.name);
    if (variable !== undefined) return variable;
  }
  return null;
}

function constantInit(variable: Variable): ESTree.Node | null {
  const [definition] = variable.defs;
  if (variable.defs.length !== 1 || definition === undefined) return null;
  const { node, parent } = definition;
  if (node.type !== "VariableDeclarator" || node.id.type !== "Identifier") return null;
  if (parent?.type !== "VariableDeclaration" || parent.kind !== "const") return null;
  return node.init;
}

function localFunction(variable: Variable): ESTree.Function | null {
  const [definition] = variable.defs;
  if (variable.defs.length !== 1 || definition?.type !== "FunctionName") return null;
  const { node } = definition;
  if (node.type !== "FunctionDeclaration") return null;
  if (node.parent?.type === "ExportNamedDeclaration") return null;
  const calledOnly = variable.references.every(
    ({ identifier }) =>
      identifier.parent?.type === "CallExpression" && identifier.parent.callee === identifier,
  );
  return calledOnly ? node : null;
}

function parameterOf(variable: Variable): {
  readonly fn: ESTree.Function | ESTree.ArrowFunctionExpression;
  readonly index: number;
} | null {
  const [definition] = variable.defs;
  if (variable.defs.length !== 1 || definition?.type !== "Parameter") return null;
  const fn = definition.node;
  if (
    fn.type !== "FunctionDeclaration" &&
    fn.type !== "FunctionExpression" &&
    fn.type !== "ArrowFunctionExpression"
  ) {
    return null;
  }
  const index = fn.params.findIndex((param) => param === definition.name);
  return index === -1 ? null : { fn, index };
}

function callSites(
  sourceCode: SourceCode,
  fn: ESTree.Function | ESTree.ArrowFunctionExpression,
): ReadonlyArray<ESTree.CallExpression> | null {
  if (fn.type !== "FunctionDeclaration" || fn.id === null) return null;
  const variable = variableOf(sourceCode, fn.id);
  if (variable === null || localFunction(variable) === null) return null;
  return variable.references.flatMap(({ identifier }) =>
    identifier.parent?.type === "CallExpression" ? [identifier.parent] : [],
  );
}

function returnedExpressions(
  fn: ESTree.Function | ESTree.ArrowFunctionExpression,
): ReadonlyArray<ESTree.Node> | null {
  const { body } = fn;
  if (body === null) return null;
  if (body.type !== "BlockStatement") return [body];
  const found: Array<ESTree.Node> = [];
  const visit = (node: ESTree.Node): boolean => {
    if (node.type === "ReturnStatement") {
      if (node.argument === null) return false;
      found.push(node.argument);
      return true;
    }
    if (
      node.type === "FunctionDeclaration" ||
      node.type === "FunctionExpression" ||
      node.type === "ArrowFunctionExpression"
    ) {
      return true;
    }
    return Object.entries(node).every(([key, child]) => {
      if (key === "parent") return true;
      if (Array.isArray(child)) return child.every((item) => !isNode(item) || visit(item));
      return !isNode(child) || visit(child);
    });
  };
  return body.body.every(visit) && found.length > 0 ? found : null;
}

function stringOf(
  sourceCode: SourceCode,
  node: ESTree.Node,
  bindings: ReadonlyMap<Variable, ESTree.Node>,
): string | null {
  const literal = staticString(node);
  if (literal !== null) return literal;
  if (node.type !== "Identifier") return null;
  const variable = variableOf(sourceCode, node);
  if (variable === null) return null;
  const bound = bindings.get(variable);
  if (bound !== undefined) return stringOf(sourceCode, bound, NO_BINDINGS);
  const init = constantInit(variable);
  return init === null ? null : stringOf(sourceCode, init, NO_BINDINGS);
}

function insideRepo(path: string): string | null {
  const normal = posix.normalize(path).replace(TRAILING_SLASH, "") || ".";
  return normal === ".." || normal.startsWith("../") ? null : normal;
}
function importedCall(
  sourceCode: SourceCode,
  callee: ESTree.Node,
  module: RegExp,
  name: string,
): boolean {
  if (callee.type !== "Identifier") return false;
  const specifier = importedFrom(variableOf(sourceCode, callee), module);
  return specifier?.type === "ImportSpecifier" && importedName(specifier.imported) === name;
}
function fileUrlPath(context: Proof, node: ESTree.Node): string | null {
  if (isImportMetaMember(node, "url")) return context.file;
  if (node.type !== "NewExpression" || node.callee.type !== "Identifier") return null;
  if (node.callee.name !== "URL" || !resolvesToGlobal(context.sourceCode, node.callee)) return null;
  const [relative, base] = node.arguments;
  const text = relative === undefined ? null : staticString(relative);
  if (text === null || !RELATIVE_URL.test(text)) return null;
  if (base === undefined || !isImportMetaMember(base, "url")) return null;
  return insideRepo(posix.join(posix.dirname(context.file), text));
}
function evaluatedPath(
  context: Proof,
  node: ESTree.Node,
  bindings: ReadonlyMap<Variable, ESTree.Node>,
  depth: number,
): string | null {
  if (depth > MAX_PATH_DEPTH) return null;
  const { sourceCode } = context;
  if (node.type === "Identifier") {
    const variable = variableOf(sourceCode, node);
    const value = variable === null ? null : (bindings.get(variable) ?? constantInit(variable));
    return value === null ? null : evaluatedPath(context, value, NO_BINDINGS, depth + 1);
  }
  if (isImportMetaMember(node, "filename")) return context.file;
  if (isImportMetaMember(node, "dirname")) return posix.dirname(context.file);
  if (node.type !== "CallExpression") return null;
  const [first, ...rest] = node.arguments;
  if (first === undefined || first.type === "SpreadElement") return null;
  if (rest.length === 0 && importedCall(sourceCode, node.callee, URL_MODULE, "fileURLToPath")) {
    return fileUrlPath(context, first);
  }
  if (rest.length === 0 && importedCall(sourceCode, node.callee, PATH_MODULE, "dirname")) {
    const inner = evaluatedPath(context, first, bindings, depth + 1);
    return inner === null || inner === "." ? null : posix.dirname(inner);
  }
  if (!isPathJoin(sourceCode, node.callee)) return null;
  const base = evaluatedPath(context, first, bindings, depth + 1);
  const segments: string[] = [];
  for (const segment of rest) {
    const text = segment.type === "SpreadElement" ? null : stringOf(sourceCode, segment, bindings);
    if (text === null || posix.isAbsolute(text)) return null;
    segments.push(text);
  }
  return base === null ? null : insideRepo(posix.join(base, ...segments));
}
function joinedProgram(
  context: Proof,
  call: ESTree.CallExpression,
  bindings: ReadonlyMap<Variable, ESTree.Node>,
): Program | null {
  if (!isPathJoin(context.sourceCode, call.callee)) return null;
  const path = evaluatedPath(context, call, bindings, 0);
  if (path === null) return null;
  const binary = BUILT_BINARY.exec(path)?.[1];
  if (binary !== undefined) return workspaceBinaries(context.root).has(binary) ? "native" : null;
  return REPO_SCRIPTS[path] ?? null;
}

function helperProgram(context: Proof, call: ESTree.CallExpression): Program | null {
  const { sourceCode } = context;
  if (call.callee.type !== "Identifier") return null;
  const variable = variableOf(sourceCode, call.callee);
  const fn = variable === null ? null : localFunction(variable);
  const returned = fn === null ? null : returnedExpressions(fn);
  if (fn === null || returned === null) return null;
  const values = new Map<Variable, ESTree.Node>();
  fn.params.forEach((param, index) => {
    const argument = call.arguments[index];
    if (param.type !== "Identifier" || argument === undefined) return;
    const parameter = variableOf(sourceCode, param);
    if (parameter !== null) values.set(parameter, argument);
  });
  const programs = returned.map((expression) => programOf(context, expression, values));
  const [first] = programs;
  if (first === undefined || first === null) return null;
  return programs.every((program) => program === first) ? first : null;
}

function programOf(
  context: Proof,
  node: ESTree.Node,
  bindings: ReadonlyMap<Variable, ESTree.Node>,
): Program | null {
  const literal = staticString(node);
  if (literal !== null) return PROGRAMS[literal] ?? null;
  if (node.type === "Identifier") {
    const variable = variableOf(context.sourceCode, node);
    if (variable === null) return null;
    const bound = bindings.get(variable);
    if (bound !== undefined) return programOf(context, bound, NO_BINDINGS);
    const init = constantInit(variable);
    return init === null ? null : programOf(context, init, NO_BINDINGS);
  }
  if (node.type !== "CallExpression") return null;
  return joinedProgram(context, node, bindings) ?? helperProgram(context, node);
}

function crossProduct(
  heads: ReadonlyArray<ReadonlyArray<Element>>,
  tails: ReadonlyArray<ReadonlyArray<Element>>,
): ReadonlyArray<ReadonlyArray<Element>> {
  const combined = heads.flatMap((head) => tails.map((tail) => [...head, ...tail]));
  return combined.length > MAX_ALTERNATIVES ? [[UNKNOWN]] : combined;
}

function spreadAlternatives(
  sourceCode: SourceCode,
  node: ESTree.Node,
): ReadonlyArray<ReadonlyArray<Element>> {
  if (node.type === "CallExpression" && node.callee.type === "MemberExpression") {
    const method = propertyName(node.callee.property, node.callee.computed);
    if (method === "map") return [[COMPUTED]];
    const [mapper] = node.arguments;
    if (method === "flatMap" && mapper?.type === "ArrowFunctionExpression") {
      const returned = returnedExpressions(mapper);
      const [only] = returned ?? [];
      if (returned?.length === 1 && only?.type === "ArrayExpression") {
        return alternativesOf(sourceCode, only, NO_BINDINGS);
      }
    }
  }
  return argumentArrays(sourceCode, node, NO_BINDINGS) ?? [[UNKNOWN]];
}

function alternativesOf(
  sourceCode: SourceCode,
  array: ESTree.ArrayExpression,
  bindings: ReadonlyMap<Variable, ESTree.Node>,
): ReadonlyArray<ReadonlyArray<Element>> {
  let alternatives: ReadonlyArray<ReadonlyArray<Element>> = [[]];
  for (const element of array.elements) {
    if (element === null) {
      alternatives = crossProduct(alternatives, [[UNKNOWN]]);
    } else if (element.type === "SpreadElement") {
      alternatives = crossProduct(alternatives, spreadAlternatives(sourceCode, element.argument));
    } else {
      const text = stringOf(sourceCode, element, bindings);
      alternatives = crossProduct(alternatives, [
        [text === null ? COMPUTED : { kind: "literal", text }],
      ]);
    }
  }
  return alternatives;
}

function argumentArrays(
  sourceCode: SourceCode,
  node: ESTree.Node | undefined,
  bindings: ReadonlyMap<Variable, ESTree.Node>,
): ReadonlyArray<ReadonlyArray<Element>> | null {
  if (node === undefined) return [[]];
  if (node.type === "ArrayExpression") return alternativesOf(sourceCode, node, bindings);
  if (node.type !== "Identifier") return null;
  const variable = variableOf(sourceCode, node);
  if (variable === null) return null;
  const bound = bindings.get(variable);
  if (bound !== undefined) return argumentArrays(sourceCode, bound, NO_BINDINGS);
  if (!unmutated(sourceCode, variable)) return null;
  const init = constantInit(variable);
  if (init !== null) return argumentArrays(sourceCode, init, NO_BINDINGS);
  const parameter = parameterOf(variable);
  const sites = parameter === null ? null : callSites(sourceCode, parameter.fn);
  if (parameter === null || sites === null || sites.length === 0) return null;
  const arrays = sites.map((site) =>
    argumentArrays(sourceCode, site.arguments[parameter.index], NO_BINDINGS),
  );
  if (!arrays.every((array) => array !== null)) return null;
  const all = arrays.flat();
  return all.length > MAX_ALTERNATIVES ? null : all;
}

function cargoArgumentsAllowed(elements: ReadonlyArray<Element>): boolean {
  const [subcommand, ...rest] = elements;
  if (subcommand?.kind !== "literal" || !CARGO_SUBCOMMANDS.has(subcommand.text)) return false;
  let valueExpected = false;
  for (const element of rest) {
    if (element.kind === "literal" && element.text === ARGUMENTS_END && !valueExpected) return true;
    if (valueExpected) {
      if (element.kind === "unknown") return false;
      valueExpected = false;
    } else if (element.kind !== "literal") {
      return false;
    } else if (CARGO_VALUED.has(element.text)) {
      valueExpected = true;
    } else if (!CARGO_SWITCHES.has(element.text)) {
      return false;
    }
  }
  return !valueExpected;
}

function gitArgumentsAllowed(elements: ReadonlyArray<Element>): boolean {
  const [subcommand, ...rest] = elements;
  if (subcommand?.kind !== "literal" || !GIT_SUBCOMMANDS.has(subcommand.text)) return false;
  const textconvOff = rest.some(
    (element) => element.kind === "literal" && element.text === NO_TEXTCONV,
  );
  if (subcommand.text === GIT_SHOW && !textconvOff) return false;
  return rest.every(
    (element) =>
      element.kind === "computed" ||
      (element.kind === "literal" && !GIT_COMMAND_RUNNERS.test(element.text)),
  );
}

function runsAtRepoRoot(context: Proof, options: ESTree.Node | undefined): boolean {
  if (options?.type !== "ObjectExpression") return false;
  return options.properties.some(
    (property) =>
      property.type === "Property" &&
      propertyName(property.key, property.computed) === CWD &&
      evaluatedPath(context, property.value, NO_BINDINGS, 0) === REPO_ROOT_PATH,
  );
}

function optionsReadable(options: ESTree.Node | undefined): boolean {
  if (options === undefined) return true;
  if (options.type !== "ObjectExpression") return false;
  return options.properties.every((property) => {
    if (property.type !== "Property") return false;
    const name = propertyName(property.key, property.computed);
    return name !== null && READABLE_OPTIONS.has(name);
  });
}

function runsOnlyNamedPrograms(context: Proof, call: ESTree.CallExpression): boolean {
  const [command, args, options] = call.arguments;
  if (command === undefined) return true;
  const argsAreOptions = args?.type === "ObjectExpression";
  const settings = argsAreOptions ? args : options;
  if (!optionsReadable(settings)) return false;
  const program = programOf(context, command, NO_BINDINGS);
  if (program === null) return false;
  if (program === "native") return true;
  if (program === "cargo" && !runsAtRepoRoot(context, settings)) return false;
  const arrays = argumentArrays(context.sourceCode, argsAreOptions ? undefined : args, NO_BINDINGS);
  if (arrays === null) return false;
  return arrays.every((elements) =>
    program === "cargo" ? cargoArgumentsAllowed(elements) : gitArgumentsAllowed(elements),
  );
}

function runnerUses(context: Proof, node: ESTree.Node): ReadonlyArray<ESTree.Node> {
  const { parent } = node;
  if (parent === null || isProbe(node)) return [];
  if (parent.type === "CallExpression" && parent.callee === node) {
    return runsOnlyNamedPrograms(context, parent) ? [] : [parent];
  }
  return [node];
}

function moduleUses(context: Proof, node: ESTree.Node): ReadonlyArray<ESTree.Node> {
  return useOf(node).flatMap((use) => {
    if (use.kind === "opaque" || !RUNNERS.has(use.name)) return [use.node];
    return use.node.type === "MemberExpression" ? runnerUses(context, use.node) : [use.node];
  });
}

export function childProcessProblems(
  sourceCode: SourceCode,
  root: string,
  file: string,
  node: ESTree.ImportDeclaration,
): ReadonlyArray<ESTree.Node> {
  if (node.importKind === "type" || !CHILD_PROCESS.test(node.source.value)) return [];
  const context: Proof = { sourceCode, root, file };
  return node.specifiers.flatMap((specifier): ReadonlyArray<ESTree.Node> => {
    if (specifier.type === "ImportSpecifier" && specifier.importKind === "type") return [];
    const reads = sourceCode
      .getDeclaredVariables(specifier)
      .flatMap((variable) => variable.references.map(({ identifier }) => identifier));
    if (specifier.type === "ImportDefaultSpecifier") return [specifier];
    if (specifier.type === "ImportNamespaceSpecifier") {
      return reads.flatMap((read) => moduleUses(context, read));
    }
    if (!RUNNERS.has(importedName(specifier.imported))) return [specifier];
    return reads.flatMap((read) => runnerUses(context, read));
  });
}
