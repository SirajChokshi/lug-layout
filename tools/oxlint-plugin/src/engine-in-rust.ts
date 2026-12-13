import { defineRule, type ESTree, type Visitor } from "@oxlint/plugins";
import { join, posix } from "node:path";
import {
  bindingUses,
  inTypePosition,
  propertyName,
  isImportMetaMember,
  staticString,
  walkNamespace,
  type BindingUse,
  type NamespaceVisitor,
} from "./binding-uses.ts";
import { engineRuleScope, importEdge, isEngineFile, parseEngineRatchet } from "./engine-ratchet.ts";
import {
  FileMemo,
  definingModule,
  definitionOf,
  exportedNames,
  importedName,
  namespaceOf,
  repoPath,
  repoRootOf,
  resolveSpecifier,
  stringOption,
  WHOLE_NAMESPACE,
} from "./repo-modules.ts";
import {
  CHILD_PROCESS_BUILTIN,
  CHILD_PROCESS_TEXT,
  childProcessProblems,
} from "./child-processes.ts";
import {
  ALLOWED_BUILTINS,
  LOADER_TEXT,
  REQUIRE_SELECTOR,
  createRequireUses,
  isCreateRequireRead,
  isNodeModule,
  nodeModuleImportUses,
  reachesBuiltinLoader,
  requireUses,
  type LoaderUse,
} from "./module-loaders.ts";
import {
  RATCHET_GLOBAL_SELECTOR,
  STRING_RUNNER_TEXT,
  isDeclaration,
  resolvesToGlobal,
  isUrlSpecifier,
  runsString,
  runtimeGlobalFindings,
} from "./runtime-code.ts";
import {
  GLOBAL_MEMBER_SELECTOR,
  LEGACY_DEFINER_SELECTOR,
  LEGACY_DEFINER_TEXT,
  PROTOTYPE_GETTER_SELECTOR,
  PROTOTYPE_READ_SELECTOR,
  PROTOTYPE_TEXT,
  REFLECTION_SELECTOR,
  REFLECTION_TEXT,
  REFLECTIVE_CALL_SELECTOR,
  SelfModification,
  WRITE_SELECTOR,
} from "./self-modification.ts";

const ratchets = new FileMemo(parseEngineRatchet);

const TEST_MODULE = /(?:^|\/)bench\/|\.test\.[cm]?[jt]sx?$|test-support/;
const GLOB_CHARACTER = /[*?[{]/;
const LITERAL_EXTENSION = /\.[\w-]+$/;
const TRAILING_SLASH = /\/$/;
const IMPORT_META_TEXT = /\bimport\s*\.\s*meta\b/;
const SCRIPT_MODULE = /\.[cm]?[jt]sx?$/;
const ASSET_FILE = /\.(?:json|css|svg|png|jpe?g|gif|webp|avif|woff2?|ttf|otf|wasm|txt|csv)$/;
const WORKER_TEXT = /\b(?:Worker|SharedWorker|serviceWorker|addModule|importScripts)\b/;
const WORKER_CONSTRUCTORS: ReadonlySet<string> = new Set(["Worker", "SharedWorker"]);
const IMPORT_SCRIPTS = "importScripts";
const FINDING_MESSAGES = {
  code: "runtimeCode",
  handOff: "globalObject",
  processMember: "processMember",
} as const;

function startsScript(callee: ESTree.MemberExpression): boolean {
  const method = propertyName(callee.property, callee.computed);
  if (method === "addModule") return true;
  if (method !== "register" || callee.object.type !== "MemberExpression") return false;
  return propertyName(callee.object.property, callee.object.computed) === "serviceWorker";
}
const URL_QUERY = /[?&](?:url|raw)\b/;
const LINT_CONFIG = ".oxlintrc.json";
const lintScopes = new FileMemo((text) => engineRuleScope(JSON.parse(text)));

function globMayMatchExempt(pattern: string): boolean {
  if (!GLOB_CHARACTER.test(pattern)) return TEST_MODULE.test(pattern) && !ASSET_FILE.test(pattern);
  const name = pattern.slice(pattern.lastIndexOf("/") + 1);
  const extension = LITERAL_EXTENSION.exec(name)?.[0];
  return extension === undefined || SCRIPT_MODULE.test(extension);
}

function lineCount(text: string): number {
  return text.split("\n").length - 1;
}

export const engineInRust = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Keep primitive LEGO engine work in Rust: TypeScript engine files only shrink, and no new code imports them.",
    },
    messages: {
      missingRatchet: "The engine ratchet {{ratchet}} named in .oxlintrc.json doesn't exist.",
      newEngineFile:
        "{{file}} is a new TypeScript file in an engine directory. Write geometry, connectors, snapping, collision, support, mating and placement search in Rust (crates/brick-layout or a plugin crate) and call it through packages/domain/src/layout-kernel.ts (.cursor/rules/engine-in-rust.mdc).",
      overBudget:
        "{{file}} has {{lines}} lines, over its budget of {{budget}} in {{ratchet}}. TypeScript engine files only shrink: make this change in Rust, or remove as many lines as you add (.cursor/rules/engine-in-rust.mdc).",
      underBudget:
        "{{file}} has {{lines}} lines, under its budget of {{budget}}: lower its entry in {{ratchet}} to {{lines}}, so the lines can't come back.",
      newImport:
        "{{file}} newly imports {{name}} from the TypeScript engine file {{target}}. Reach the engine through the layout module (packages/domain/src/layout-kernel.ts) and port what it lacks to Rust (.cursor/rules/engine-in-rust.mdc).",
      staleImport:
        "{{file}} no longer imports {{edge}}: remove it from the file's imports entry in {{ratchet}}, so it can't come back.",
      wholeNamespace:
        "{{file}} uses the whole namespace of {{module}}, which reaches TypeScript engine files, so the ratchet can't tell which of their exports it takes: import the names it uses (.cursor/rules/engine-in-rust.mdc).",
      dynamicImport:
        "{{file}} imports {{module}} at run time, and {{module}} reaches TypeScript engine files. The ratchet follows only static imports: reach the engine through the layout module (packages/domain/src/layout-kernel.ts) (.cursor/rules/engine-in-rust.mdc).",
      computedImport:
        "{{file}} imports a module whose path is computed at run time, so the ratchet can't check it for TypeScript engine files: import it by a literal path (.cursor/rules/engine-in-rust.mdc).",
      urlImport:
        "{{file}} imports {{specifier}}, code the ratchet can't read: import modules by package name or relative path (.cursor/rules/engine-in-rust.mdc).",
      uncheckedModule:
        "{{file}} takes {{module}}, which the engine rules don't check (a test, test-support or bench module, or a script outside the files they cover): take it from a module they cover (.cursor/rules/engine-in-rust.mdc).",
      unresolvedModule:
        "{{file}} takes {{specifier}}, which doesn't resolve to a file the engine rules cover or to a dependency pnpm-lock.yaml resolves from the registry, so the ratchet can't prove it holds no engine code: import a covered module or a declared package (.cursor/rules/engine-in-rust.mdc).",
      builtinModule:
        "{{file}} takes the Node built-in {{name}}, which isn't one engine-adjacent code may use (path, fs, fs/promises, crypto, url, child_process, zlib, util, os, timers/promises, v8, module): code from strings and other loaders stay out (.cursor/rules/engine-in-rust.mdc).",
      childProcess:
        "{{file}} starts a child process the ratchet can't prove runs an allowlisted program with allowed arguments (cargo build or run, git ls-files, show, cat-file, merge-base or rev-parse, or the target/release or target/debug path of a workspace crate's binary, joined by node:path), through spawn, spawnSync, execFile or execFileSync with readable options and argument arrays nothing changes after they're built: run one of those (.cursor/rules/engine-in-rust.mdc).",
      childProcessRoute:
        "{{file}} reaches child_process other than through a static import, where the ratchet checks what it runs: import it statically (.cursor/rules/engine-in-rust.mdc).",
      workerScript:
        '{{file}} starts a worker, worklet or imported script from something the ratchet can\'t prove is a covered module: give it new URL("<covered module>", import.meta.url) (.cursor/rules/engine-in-rust.mdc).',
      loader:
        "{{file}} reaches Node's module loader in a way the ratchet can't follow (node:module beyond a named createRequire, getBuiltinModule of it, or a require function handed on): import modules by name (.cursor/rules/engine-in-rust.mdc).",
      globImport:
        "{{file}} imports by the glob {{pattern}}, which can reach TypeScript engine files, or test, test-support or bench modules, that the ratchet can't name: import the modules it needs (.cursor/rules/engine-in-rust.mdc).",
      globalObject:
        "{{file}} hands the global object on or reads it by a computed key, which reaches eval and the timers, so the ratchet can't see what it runs: read its members by name (.cursor/rules/engine-in-rust.mdc).",
      processMember:
        "{{file}} uses a member of process other than the ones covered files use (argv, env, exitCode, stdout, stderr, pid, execArgv, and kill only as process.kill(pid, 0)). Node keeps adding members that load or run code or change the environment (dlopen, execve, loadEnvFile), and another signal can open its inspector, so the rest are refused: use one of those (.cursor/rules/engine-in-rust.mdc).",
      selfModification:
        "{{file}} changes a built-in, its prototype, the global object, import.meta, an imported module or the working directory at run time, which can change what checked code does: leave them as they load (.cursor/rules/engine-in-rust.mdc).",
      runtimeCode:
        "{{file}} builds code from a string at run time, which can import TypeScript engine files the ratchet can't see: write it as code (.cursor/rules/engine-in-rust.mdc).",
    },
    schema: [
      {
        type: "object",
        properties: { ratchet: { type: "string" } },
        required: ["ratchet"],
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const root = repoRootOf(context.filename);
    const ratchetPath = stringOption(context.options, "ratchet");
    if (root === null || ratchetPath === null) return {};
    const ratchet = ratchets.get(join(root, ratchetPath));
    if (ratchet === null) {
      return {
        Program(node) {
          context.report({ node, messageId: "missingRatchet", data: { ratchet: ratchetPath } });
        },
      };
    }
    const file = repoPath(root, context.filename);
    const engineFile = isEngineFile(ratchet, file);
    const allowed = new Set(ratchet.imports[file]);
    const seen = new Set<string>();
    const takes = (node: ESTree.Node, target: string, name: string): void => {
      if (!isEngineFile(ratchet, target)) return;
      const edge = importEdge(target, name);
      seen.add(edge);
      if (!allowed.has(edge)) {
        context.report({ node, messageId: "newImport", data: { file, name, target } });
      }
    };
    const reachesEngine = (module: string, visited = new Set<string>()): boolean => {
      if (engineFile) return false;
      if (isEngineFile(ratchet, module)) return true;
      if (visited.has(module)) return false;
      visited.add(module);
      return [...exportedNames(root, module)].some((name) => {
        const inner = namespaceOf(root, module, name);
        return inner === null
          ? isEngineFile(ratchet, definingModule(root, module, name))
          : reachesEngine(inner, visited);
      });
    };
    const namespaceVisitor: NamespaceVisitor = {
      descend: (module) => !isEngineFile(ratchet, module),
      member: (module, name, node) => takes(node, definingModule(root, module, name), name),
      whole: (module, node) => {
        if (reachesEngine(module)) {
          context.report({ node, messageId: "wholeNamespace", data: { file, module } });
        }
      },
    };
    const engineFiles = [...ratchet.engineDirectories, ...Object.keys(ratchet.files)];
    const globImportsUnchecked = (pattern: string, onlyUrls: boolean): boolean => {
      if (!pattern.startsWith(".")) return !pattern.startsWith("!");
      if (!onlyUrls && globMayMatchExempt(pattern)) return true;
      const fixed = pattern.slice(
        0,
        pattern.search(GLOB_CHARACTER) === -1 ? undefined : pattern.search(GLOB_CHARACTER),
      );
      const base = posix
        .normalize(
          posix.join(posix.dirname(file), fixed.endsWith("/") ? fixed : posix.dirname(fixed)),
        )
        .replace(TRAILING_SLASH, "");
      const reachesEngineFiles = engineFiles.some(
        (path) => path.startsWith(`${base}/`) || base === path || base.startsWith(`${path}/`),
      );
      return (!engineFile && reachesEngineFiles) || (!onlyUrls && !isChecked(`${base}/module.ts`));
    };
    const checkedScope = lintScopes.get(join(root, LINT_CONFIG));
    const isChecked = (path: string): boolean =>
      checkedScope === null || checkedScope.some((glob) => glob.test(path));
    const proveCovered = (
      node: ESTree.Node,
      specifier: string,
      route: "static" | "other",
    ): string | null => {
      if (isUrlSpecifier(specifier)) {
        context.report({ node, messageId: "urlImport", data: { file, specifier } });
        return null;
      }
      const resolution = resolveSpecifier(root, file, specifier);
      switch (resolution.kind) {
        case "builtin":
          if (resolution.name === CHILD_PROCESS_BUILTIN && route !== "static") {
            context.report({ node, messageId: "childProcessRoute", data: { file } });
          } else if (!ALLOWED_BUILTINS.has(resolution.name)) {
            context.report({
              node,
              messageId: "builtinModule",
              data: { file, name: resolution.name },
            });
          }
          return null;
        case "external":
          return null;
        case "unresolved":
          context.report({ node, messageId: "unresolvedModule", data: { file, specifier } });
          return null;
        case "modules":
          for (const module of resolution.modules) {
            if (ASSET_FILE.test(module)) continue;
            if (!SCRIPT_MODULE.test(module) || TEST_MODULE.test(module) || !isChecked(module)) {
              context.report({ node, messageId: "uncheckedModule", data: { file, module } });
            }
          }
          return resolution.modules.find((module) => SCRIPT_MODULE.test(module)) ?? null;
        default: {
          const unhandled: never = resolution;
          throw new Error(`unhandled resolution ${String(unhandled)}`);
        }
      }
    };
    const mayLoad = LOADER_TEXT.test(context.sourceCode.text);
    const mayRunChildren = CHILD_PROCESS_TEXT.test(context.sourceCode.text);
    const mayStartWorkers = WORKER_TEXT.test(context.sourceCode.text);
    const workerScript = (node: ESTree.Node, script: ESTree.Node | undefined): void => {
      const source =
        script?.type === "NewExpression" &&
        script.callee.type === "Identifier" &&
        script.callee.name === "URL" &&
        script.arguments[1] !== undefined &&
        isImportMetaMember(script.arguments[1], "url")
          ? script.arguments[0]
          : script;
      if (source === undefined || staticString(source) === null) {
        context.report({ node, messageId: "workerScript", data: { file } });
      } else {
        reachedAtRunTime(node, source);
      }
    };
    const mayRunStrings = STRING_RUNNER_TEXT.test(context.sourceCode.text);
    const mayLoadAtRunTime = mayLoad || IMPORT_META_TEXT.test(context.sourceCode.text);
    const reachesLoader = (node: ESTree.Node): void => {
      context.report({ node, messageId: "loader", data: { file } });
    };
    const reachedAtRunTime = (node: ESTree.Node, source: ESTree.Node | undefined): void => {
      if (source === undefined) return;
      const specifier = staticString(source);
      if (specifier === null) {
        context.report({ node, messageId: "computedImport", data: { file } });
        return;
      }
      if (isNodeModule(specifier)) {
        reachesLoader(node);
        return;
      }
      const module = proveCovered(node, specifier, "other");
      if (module !== null && reachesEngine(module)) {
        context.report({ node, messageId: "dynamicImport", data: { file, module } });
      }
    };
    const loaderUses = (uses: ReadonlyArray<LoaderUse>): void => {
      for (const use of uses) {
        if (use.kind === "load") reachedAtRunTime(use.node, use.node.arguments[0]);
        else reachesLoader(use.node);
      }
    };
    const selfModification = new SelfModification(context.sourceCode);
    const changesAtRunTime = (node: ESTree.Node): void => {
      context.report({ node, messageId: "selfModification", data: { file } });
    };
    const { text } = context.sourceCode;
    const prototypeVisitors: Visitor = PROTOTYPE_TEXT.test(text)
      ? {
          [`${PROTOTYPE_READ_SELECTOR}, ${PROTOTYPE_GETTER_SELECTOR}`](node: ESTree.Node) {
            if (selfModification.prototypeEscapes(node)) changesAtRunTime(node);
          },
        }
      : {};
    const reflectionVisitors: Visitor = REFLECTION_TEXT.test(text)
      ? {
          [REFLECTION_SELECTOR](node: ESTree.Node) {
            for (const use of selfModification.reflectionEscapes(node)) changesAtRunTime(use);
          },
          [GLOBAL_MEMBER_SELECTOR](node: ESTree.Node) {
            if (node.type === "MemberExpression" && selfModification.readOffGlobalObject(node)) {
              changesAtRunTime(node);
            }
          },
          [REFLECTIVE_CALL_SELECTOR](node: ESTree.Node) {
            if (node.type === "CallExpression") selfModification.recordReflectiveCall(node);
          },
        }
      : {};
    const legacyVisitors: Visitor = LEGACY_DEFINER_TEXT.test(text)
      ? {
          [LEGACY_DEFINER_SELECTOR](node: ESTree.Node) {
            if (node.type === "MemberExpression" && selfModification.legacyDefiner(node)) {
              changesAtRunTime(node);
            }
          },
        }
      : {};
    const visitors: Visitor = {
      ...prototypeVisitors,
      ...reflectionVisitors,
      ...legacyVisitors,
      [WRITE_SELECTOR](node: ESTree.Node) {
        selfModification.recordWrite(node);
      },
      MetaProperty(node) {
        if (selfModification.importMetaEscapes(node)) changesAtRunTime(node);
      },
      [RATCHET_GLOBAL_SELECTOR](node: ESTree.Node) {
        for (const finding of runtimeGlobalFindings(context.sourceCode, node, true)) {
          const messageId = FINDING_MESSAGES[finding.kind];
          context.report({ node: finding.node, messageId, data: { file } });
        }
      },
      ImportDeclaration(node) {
        if (mayLoad) loaderUses(nodeModuleImportUses(context.sourceCode, node));
        if (mayRunChildren) {
          for (const problem of childProcessProblems(context.sourceCode, root, file, node)) {
            context.report({ node: problem, messageId: "childProcess", data: { file } });
          }
        }
        if (node.importKind === "type") return;
        const module = proveCovered(node, node.source.value, "static");
        if (module === null || engineFile) return;
        for (const specifier of node.specifiers) {
          const uses = (): ReadonlyArray<BindingUse> => bindingUses(context.sourceCode, specifier);
          if (specifier.type === "ImportSpecifier") {
            if (specifier.importKind === "type") continue;
            const name = importedName(specifier.imported);
            const definition = definitionOf(root, module, name);
            if (
              definition.name === WHOLE_NAMESPACE &&
              namespaceVisitor.descend(definition.module)
            ) {
              walkNamespace(root, uses(), definition.module, namespaceVisitor);
            } else {
              takes(specifier, definition.module, name);
            }
          } else if (isEngineFile(ratchet, module)) {
            takes(specifier, module, WHOLE_NAMESPACE);
          } else {
            walkNamespace(root, uses(), module, namespaceVisitor);
          }
        }
      },
      ImportExpression(node) {
        reachedAtRunTime(node, node.source);
      },
      ExportNamedDeclaration(node) {
        if (node.source !== null && node.exportKind !== "type") {
          proveCovered(node, node.source.value, "other");
        }
      },
      ExportAllDeclaration(node) {
        if (node.exportKind !== "type") proveCovered(node, node.source.value, "other");
      },
      TSImportEqualsDeclaration(node) {
        if (
          node.importKind === "type" ||
          node.moduleReference.type !== "TSExternalModuleReference"
        ) {
          return;
        }
        reachedAtRunTime(node, node.moduleReference.expression);
      },
      Program(node) {
        if (!engineFile) return;
        const budget = ratchet.files[file];
        const lines = lineCount(context.sourceCode.text);
        const data = { file, lines, budget, ratchet: ratchetPath };
        if (budget === undefined) context.report({ node, messageId: "newEngineFile", data });
        else if (lines > budget) context.report({ node, messageId: "overBudget", data });
        else if (lines < budget) context.report({ node, messageId: "underBudget", data });
      },
      "Program:exit"(node) {
        for (const finding of selfModification.findings()) changesAtRunTime(finding);
        for (const edge of allowed) {
          if (!seen.has(edge)) {
            context.report({
              node,
              messageId: "staleImport",
              data: { file, edge, ratchet: ratchetPath },
            });
          }
        }
      },
    };
    if (!mayRunStrings && !mayLoadAtRunTime && !mayStartWorkers) return visitors;
    const loaderVisitors: Visitor = mayLoad
      ? {
          [REQUIRE_SELECTOR](node: ESTree.Node) {
            if (node.type !== "Identifier" || isDeclaration(node) || inTypePosition(node)) return;
            if (resolvesToGlobal(context.sourceCode, node)) {
              loaderUses(requireUses(context.sourceCode, node));
            }
          },
          MemberExpression(node) {
            if (isCreateRequireRead(node)) loaderUses(createRequireUses(context.sourceCode, node));
          },
        }
      : {};
    return {
      ...visitors,
      ...loaderVisitors,
      CallExpression(node) {
        if (runsString(node)) context.report({ node, messageId: "runtimeCode", data: { file } });
        if (mayStartWorkers) {
          const { callee } = node;
          if (callee.type === "Identifier" && callee.name === IMPORT_SCRIPTS) {
            context.report({ node, messageId: "workerScript", data: { file } });
          } else if (callee.type === "MemberExpression" && startsScript(callee)) {
            workerScript(node, node.arguments[0]);
          }
        }
        if (mayLoad && reachesBuiltinLoader(node)) reachesLoader(node);
        if (!isImportMetaMember(node.callee, "glob")) return;
        const [patterns, options] = node.arguments;
        const onlyUrls =
          options?.type === "ObjectExpression" &&
          options.properties.some(
            (property) =>
              property.type === "Property" &&
              propertyName(property.key, property.computed) === "query" &&
              URL_QUERY.test(staticString(property.value) ?? ""),
          );
        const listed =
          patterns === undefined
            ? []
            : patterns.type === "ArrayExpression"
              ? patterns.elements.map((element) =>
                  element === null ? null : staticString(element),
                )
              : [staticString(patterns)];
        for (const pattern of listed) {
          if (pattern === null || globImportsUnchecked(pattern, onlyUrls)) {
            context.report({
              node,
              messageId: "globImport",
              data: { file, pattern: pattern ?? "computed at run time" },
            });
            return;
          }
        }
      },
      NewExpression(node) {
        if (runsString(node)) context.report({ node, messageId: "runtimeCode", data: { file } });
        if (
          mayStartWorkers &&
          node.callee.type === "Identifier" &&
          WORKER_CONSTRUCTORS.has(node.callee.name) &&
          resolvesToGlobal(context.sourceCode, node.callee)
        ) {
          workerScript(node, node.arguments[0]);
        }
        const [first, base] = node.arguments;
        if (node.callee.type !== "Identifier" || node.callee.name !== "URL") return;
        if (first === undefined || base === undefined || !isImportMetaMember(base, "url")) return;
        const specifier = staticString(first);
        if (specifier === null || isUrlSpecifier(specifier)) return;
        if (resolveSpecifier(root, file, specifier).kind !== "modules") return;
        const module = proveCovered(node, specifier, "other");
        if (module !== null && reachesEngine(module)) {
          context.report({ node, messageId: "dynamicImport", data: { file, module } });
        }
      },
    };
  },
});
