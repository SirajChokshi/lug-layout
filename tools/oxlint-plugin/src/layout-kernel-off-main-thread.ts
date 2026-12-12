import { defineRule, type ESTree } from "@oxlint/plugins";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  bindingUses,
  inTypePosition,
  isImportMetaMember,
  propertyName,
  staticString,
  useOf,
  walkNamespace,
  type NamespaceVisitor,
} from "./binding-uses.ts";
import {
  definitionOf,
  exportedNames,
  importedName,
  namespaceOf,
  repoPath,
  repoRootOf,
  resolveModule,
  stringOption,
  WHOLE_NAMESPACE,
} from "./repo-modules.ts";
import {
  GLOBAL_OBJECTS,
  RUNTIME_GLOBAL_SELECTOR,
  isDeclaration,
  isProbe,
  resolvesToGlobal,
  isUrlSpecifier,
  isWasmSpecifier,
  runsString,
  runtimeGlobalFindings,
} from "./runtime-code.ts";

const KERNEL_BINDING = /^(?:LayoutKernel|Kernel[A-Z])/;
const INSTANTIATING = new Set(["instantiate", "instantiateStreaming", "Instance"]);
const WEB_ASSEMBLY = "WebAssembly";
const WEB_ASSEMBLY_SELECTOR = `Identifier[name="${WEB_ASSEMBLY}"]`;
const SHARED_SCOPE = "shared";
const INSTANTIATING_QUERY = /init/;

function globInstantiates(node: ESTree.CallExpression): boolean {
  const [patterns, options] = node.arguments;
  const listed =
    patterns?.type === "ArrayExpression"
      ? patterns.elements.map((element) => (element === null ? null : staticString(element)))
      : [patterns === undefined ? null : staticString(patterns)];
  if (
    listed.some(
      (pattern) => pattern === null || isWasmSpecifier(pattern) || pattern.includes(".wasm"),
    )
  ) {
    return true;
  }
  if (options === undefined) return false;
  if (options.type !== "ObjectExpression") return true;
  return options.properties.some((property) => {
    if (property.type !== "Property") return true;
    if (propertyName(property.key, property.computed) !== "query") return false;
    const query = staticString(property.value);
    return query === null || INSTANTIATING_QUERY.test(query);
  });
}

function destructuresWebAssembly(node: ESTree.Node): boolean {
  return (
    node.type === "Identifier" &&
    GLOBAL_OBJECTS.has(node.name) &&
    !isDeclaration(node) &&
    !inTypePosition(node) &&
    useOf(node).some(
      (use) =>
        use.kind === "member" && use.name === WEB_ASSEMBLY && use.node.type !== "MemberExpression",
    )
  );
}

export const layoutKernelOffMainThread = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Once the layout worker exists, main-thread code never runs the layout module synchronously.",
    },
    messages: {
      synchronousKernel:
        "{{name}} runs the layout module on the main thread, but {{host}} hosts it now: post the request to the layout worker and read its reply (.cursor/rules/engine-in-rust.mdc).",
      kernelNamespace:
        "This uses the whole namespace of {{module}}, which exports layout kernel classes, so the guard can't tell whether it runs one on the main thread, but {{host}} hosts the layout module now: import the names it uses (.cursor/rules/engine-in-rust.mdc).",
      kernelImport:
        "This loads {{module}} at run time, which could run the layout module on the main thread, but {{host}} hosts it now: import what it needs statically (.cursor/rules/engine-in-rust.mdc).",
      webAssemblyHandedOn:
        "This hands WebAssembly or the global object on, so the guard can't see whether it instantiates the layout module on the main thread, but {{host}} hosts it now: read WebAssembly's members directly (.cursor/rules/engine-in-rust.mdc).",
      runtimeCode:
        "This builds code from a string at run time, which could instantiate the layout module on the main thread, but {{host}} hosts it now: write it as code (.cursor/rules/engine-in-rust.mdc).",
    },
    schema: [
      {
        type: "object",
        properties: { workerHost: { type: "string" }, scope: { enum: [SHARED_SCOPE] } },
        required: ["workerHost"],
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const root = repoRootOf(context.filename);
    const workerHost = stringOption(context.options, "workerHost");
    if (root === null || workerHost === null || !existsSync(join(root, workerHost))) return {};
    const host = dirname(workerHost);
    const file = repoPath(root, context.filename);
    const { sourceCode } = context;
    const shared = stringOption(context.options, "scope") === SHARED_SCOPE;
    const report = (node: ESTree.Node, name: string): void => {
      context.report({ node, messageId: "synchronousKernel", data: { name, host } });
    };
    const handedOn = (node: ESTree.Node): void => {
      context.report({ node, messageId: "webAssemblyHandedOn", data: { host } });
    };
    const loads = (node: ESTree.Node, module: string): void => {
      context.report({ node, messageId: "kernelImport", data: { module, host } });
    };
    const runsCode = (node: ESTree.Node): void => {
      context.report({ node, messageId: "runtimeCode", data: { host } });
    };
    const webAssemblyUse = (node: ESTree.Node): void => {
      if (isProbe(node)) return;
      for (const use of useOf(node)) {
        if (use.kind === "opaque") handedOn(use.node);
        else if (INSTANTIATING.has(use.name)) report(use.node, `${WEB_ASSEMBLY}.${use.name}`);
      }
    };
    const exportsKernel = (module: string, visited = new Set<string>()): boolean => {
      if (visited.has(module)) return false;
      visited.add(module);
      return [...exportedNames(root, module)].some((name) => {
        const inner = namespaceOf(root, module, name);
        return inner === null
          ? KERNEL_BINDING.test(name) || KERNEL_BINDING.test(definitionOf(root, module, name).name)
          : exportsKernel(inner, visited);
      });
    };
    const isKernel = (module: string | null, name: string): boolean =>
      KERNEL_BINDING.test(name) ||
      (module !== null && KERNEL_BINDING.test(definitionOf(root, module, name).name));
    const namespaceVisitor: NamespaceVisitor = {
      descend: () => true,
      member: (module, name, node) => {
        if (isKernel(module, name)) report(node, name);
      },
      whole: (module, node) => {
        if (exportsKernel(module)) {
          context.report({ node, messageId: "kernelNamespace", data: { module, host } });
        }
      },
    };
    const kernelImports = (node: ESTree.ImportDeclaration): void => {
      const module = resolveModule(root, file, node.source.value);
      for (const specifier of node.specifiers) {
        const uses = (): ReturnType<typeof bindingUses> => bindingUses(sourceCode, specifier);
        if (specifier.type === "ImportSpecifier") {
          if (specifier.importKind === "type") continue;
          const name = importedName(specifier.imported);
          const definition = module === null ? null : definitionOf(root, module, name);
          if (definition?.name === WHOLE_NAMESPACE) {
            walkNamespace(root, uses(), definition.module, namespaceVisitor);
          } else if (KERNEL_BINDING.test(name) || KERNEL_BINDING.test(definition?.name ?? name)) {
            report(specifier, name);
          }
        } else if (module !== null) {
          walkNamespace(root, uses(), module, namespaceVisitor);
        } else {
          for (const use of uses()) {
            if (use.kind === "member" && KERNEL_BINDING.test(use.name)) report(use.node, use.name);
          }
        }
      }
    };
    return {
      MemberExpression(node) {
        if (propertyName(node.property, node.computed) === WEB_ASSEMBLY) webAssemblyUse(node);
      },
      CallExpression(node) {
        if (runsString(node)) runsCode(node);
        if (isImportMetaMember(node.callee, "glob") && globInstantiates(node)) {
          loads(node, "a glob that instantiates WebAssembly");
        }
      },
      NewExpression(node) {
        if (runsString(node)) runsCode(node);
      },
      ImportDeclaration(node) {
        const specifier = node.source.value;
        if (isWasmSpecifier(specifier) || isUrlSpecifier(specifier)) loads(node, specifier);
        if (!shared && node.importKind !== "type") kernelImports(node);
      },
      ImportExpression(node) {
        const specifier = staticString(node.source);
        if (specifier === null || isWasmSpecifier(specifier) || isUrlSpecifier(specifier)) {
          loads(node, specifier ?? "a computed path");
          return;
        }
        const module = resolveModule(root, file, specifier);
        if (!shared && module !== null && exportsKernel(module)) loads(node, module);
      },
      [RUNTIME_GLOBAL_SELECTOR](node: ESTree.Node) {
        for (const finding of runtimeGlobalFindings(sourceCode, node, false)) {
          if (finding.kind === "code") runsCode(finding.node);
          else handedOn(finding.node);
        }
        if (node.type === "Identifier" && destructuresWebAssembly(node)) {
          if (resolvesToGlobal(sourceCode, node)) handedOn(node);
        }
      },
      [WEB_ASSEMBLY_SELECTOR](node: ESTree.Node) {
        if (node.type !== "Identifier" || isDeclaration(node) || inTypePosition(node)) return;
        if (!isProbe(node) && resolvesToGlobal(sourceCode, node)) webAssemblyUse(node);
      },
    };
  },
});
