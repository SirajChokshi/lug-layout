import { existsSync, readdirSync, readFileSync } from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";
const SKIPPED_DIRS = new Set(["node_modules", ".git", "target", "dist", ".cache"]);
const NODE_COMMAND = /\bnode((?:[ \t]+[^\s;&|()]+)+)/gu;
const SCRIPT_PATH = /^[\w./-]+\.m?tsx?$/u;
const SEPARATE_VALUE_FLAG = /^(?:--import|--require|-r|--loader|--experimental-loader|--env-file|--conditions|-C|--watch-path)$/u;
const TRANSFORMS_TYPES = "--experimental-transform-types";
const TYPESCRIPT_FILE = /\.m?tsx?$/u;
const MODULE_FILE = /\.m?[jt]sx?$/u;
const LAZY_LOAD = /\b(?:(?:import|require)\(\s*["'`]([^"'`$]+\.m?tsx?)["'`]\s*,?\s*\)|new URL\(\s*["'`]([^"'`$]+\.m?tsx?)["'`]\s*,\s*import\.meta\.url\s*,?\s*\))/gu;
const MISSING_EXPORT = /The requested module '(.*)' does not provide an export named '(.*)'/u;
function firstLine(error) {
    return (error instanceof Error ? error.message : String(error)).split("\n")[0] ?? "";
}
function repoFiles(dir) {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory())
            return SKIPPED_DIRS.has(entry.name) ? [] : repoFiles(path);
        return entry.isFile() ? [path] : [];
    });
}
function readJson(file) {
    return JSON.parse(readFileSync(file, "utf8"));
}
function commandText(file) {
    if (file.endsWith("/package.json")) {
        const { scripts } = readJson(file);
        return Object.values(scripts ?? {}).join("\n");
    }
    const workflow = file.includes("/.github/") && /\.ya?ml$/u.test(file);
    if (!workflow && !file.endsWith(".sh") && !file.endsWith(".md"))
        return "";
    return readFileSync(file, "utf8")
        .split("\n")
        .filter((line) => file.endsWith(".md") || !line.trimStart().startsWith("#"))
        .join("\n");
}
function scriptPath(word) {
    return word.replace(/^["']|["'`.,:]*$/gu, "");
}
function nodeScripts(text) {
    const scripts = [];
    for (const [, rest = ""] of text.matchAll(NODE_COMMAND)) {
        const flags = [];
        const words = rest.trim().split(/[ \t]+/u);
        for (let index = 0; index < words.length; index++) {
            const word = words[index] ?? "";
            if (word.startsWith("-")) {
                flags.push(word);
                const next = words[index + 1];
                if (next !== undefined &&
                    (SEPARATE_VALUE_FLAG.test(word) ||
                        (!word.includes("=") && !next.startsWith("-") && !MODULE_FILE.test(scriptPath(next))))) {
                    index++;
                }
                continue;
            }
            const script = scriptPath(word);
            if (SCRIPT_PATH.test(script) && !flags.includes(TRANSFORMS_TYPES))
                scripts.push(script);
            break;
        }
    }
    return scripts;
}
function stripOnlyEntries(root) {
    const entries = new Set();
    for (const file of repoFiles(root)) {
        const fromRoot = file.includes("/.github/") || file.endsWith(".md");
        for (const script of nodeScripts(commandText(file))) {
            const beside = resolve(dirname(file), script);
            const atRoot = resolve(root, script);
            const preferred = fromRoot ? atRoot : beside;
            const fallback = fromRoot ? beside : atRoot;
            entries.add(!existsSync(preferred) && existsSync(fallback) ? fallback : preferred);
        }
        if (file.endsWith("/.oxlintrc.json")) {
            const config = readJson(file);
            for (const { jsPlugins } of [config, ...(config.overrides ?? [])]) {
                for (const entry of jsPlugins ?? []) {
                    const plugin = typeof entry === "string" ? entry : entry.specifier;
                    if (SCRIPT_PATH.test(plugin))
                        entries.add(resolve(dirname(file), plugin));
                }
            }
        }
    }
    return [...entries].toSorted();
}
function nodeResolver() {
    let job = null;
    registerHooks({
        resolve(specifier, context, nextResolve) {
            if (job === null || specifier !== job.tag)
                return nextResolve(specifier, context);
            try {
                job.outcome = nextResolve(job.specifier, { ...context, parentURL: job.parent }).url;
            }
            catch (error) {
                job.outcome = error instanceof Error ? error : new Error(String(error));
            }
            return { url: "data:text/javascript,", shortCircuit: true };
        },
    });
    let count = 0;
    return (specifier, parent) => {
        const current = {
            tag: `strip-only:${count++}`,
            specifier,
            parent,
            outcome: "",
        };
        job = current;
        void import(current.tag).catch(() => undefined);
        job = null;
        if (current.outcome instanceof Error)
            throw current.outcome;
        return current.outcome;
    };
}
function pathname(url) {
    return new URL(url).pathname;
}
function isRepoModule(root, url) {
    if (!url.startsWith("file:") || !MODULE_FILE.test(pathname(url)))
        return false;
    const file = fileURLToPath(url);
    return file.startsWith(root + "/") && !file.includes("/node_modules/");
}
async function foreignExports(url) {
    if (url.startsWith("file:") && pathname(url).endsWith(".json")) {
        JSON.parse(readFileSync(fileURLToPath(url), "utf8"));
        return ["default"];
    }
    return Object.keys((await import(url)));
}
async function stripOnly(root) {
    const issues = [];
    const report = (file, error) => {
        issues.push({ file: relative(root, file), message: firstLine(error) });
    };
    const resolveFrom = nodeResolver();
    const context = vm.createContext({});
    const loaded = new Map();
    const exportsOf = new Map();
    const compile = (javascript, url) => new vm.SourceTextModule(javascript, { context, identifier: url });
    const load = async (url) => {
        if (loaded.has(url) || exportsOf.has(url))
            return;
        if (!isRepoModule(root, url)) {
            exportsOf.set(url, []);
            exportsOf.set(url, await foreignExports(url));
            return;
        }
        const file = fileURLToPath(url);
        const source = readFileSync(file, "utf8");
        let javascript = source;
        if (file.endsWith(".tsx"))
            report(file, "Node can't load .tsx files");
        else if (TYPESCRIPT_FILE.test(file)) {
            try {
                javascript = stripTypeScriptTypes(source, { mode: "strip" });
            }
            catch (error) {
                report(file, error);
                try {
                    javascript = stripTypeScriptTypes(source, { mode: "transform" });
                }
                catch {
                    javascript = "";
                }
            }
        }
        loaded.set(url, { url, file, javascript: "", requests: [] });
        const requests = [];
        let compiled;
        try {
            compiled = compile(javascript, url);
        }
        catch (error) {
            const decorator = /^\s*@[A-Za-z_$]/mu.test(javascript);
            if (!file.endsWith(".tsx")) {
                report(file, decorator ? "TypeScript decorator is not supported in strip-only mode" : error);
            }
            if (!decorator)
                return;
            javascript = javascript.replace(/^\s*@[A-Za-z_$][^\n]*$/gmu, "");
            try {
                compiled = compile(javascript, url);
            }
            catch {
                return;
            }
        }
        for (const { specifier, attributes } of compiled.moduleRequests) {
            let target;
            try {
                target = resolveFrom(specifier, url);
            }
            catch (error) {
                report(file, error);
                continue;
            }
            const json = attributes["type"] === "json";
            const unsupported = Object.entries(attributes).find(([key, value]) => key !== "type" || value !== "json");
            if (unsupported !== undefined) {
                report(file, `Import attribute "${unsupported[0]}" with value "${unsupported[1]}" is not supported`);
            }
            else if (pathname(target).endsWith(".json") !== json) {
                report(file, json
                    ? `${specifier} is imported with { type: "json" } but isn't a JSON file`
                    : `${specifier} is a JSON file and needs an import attribute of "type: json"`);
            }
            requests.push({ specifier, url: target });
            await load(target).catch((error) => report(file, error));
        }
        for (const [, dynamic, worker] of javascript.matchAll(LAZY_LOAD)) {
            const specifier = dynamic ?? worker ?? "";
            try {
                await load(resolveFrom(specifier, url));
            }
            catch (error) {
                report(file, error);
            }
        }
        loaded.set(url, { url, file, javascript, requests });
    };
    const link = async (module, reportMissing) => {
        const known = new Map();
        for (const request of module.requests) {
            const names = known.get(request.specifier) ?? new Set();
            for (const name of exportsOf.get(request.url) ?? [])
                names.add(name);
            known.set(request.specifier, names);
        }
        for (;;) {
            const stubs = new Map();
            const compiled = compile(module.javascript, module.url);
            try {
                await compiled.link((specifier) => {
                    let stub = stubs.get(specifier);
                    if (stub === undefined) {
                        const names = [...(known.get(specifier) ?? [])];
                        stub = new vm.SyntheticModule(names, function () {
                            for (const name of names)
                                this.setExport(name, undefined);
                        }, { context });
                        stubs.set(specifier, stub);
                    }
                    return stub;
                });
                return Reflect.ownKeys(compiled.namespace).filter((name) => typeof name === "string");
            }
            catch (error) {
                const missing = MISSING_EXPORT.exec(firstLine(error));
                if (missing === null) {
                    if (reportMissing)
                        report(module.file, error);
                    return [];
                }
                const [, specifier = "", name = ""] = missing;
                if (reportMissing && known.has(specifier))
                    report(module.file, error);
                known.set(specifier, new Set([...(known.get(specifier) ?? []), name]));
            }
        }
    };
    const entries = [];
    for (const entry of stripOnlyEntries(root)) {
        if (!existsSync(entry)) {
            report(entry, "is run with plain node but doesn't exist");
            continue;
        }
        entries.push(relative(root, entry));
        await load(pathToFileURL(entry).href);
    }
    for (let changed = true; changed;) {
        changed = false;
        for (const module of loaded.values()) {
            const names = await link(module, false);
            if (names.join("\n") !== (exportsOf.get(module.url) ?? []).join("\n")) {
                exportsOf.set(module.url, names);
                changed = true;
            }
        }
    }
    for (const module of loaded.values())
        await link(module, true);
    const files = [...loaded.values()]
        .filter((module) => TYPESCRIPT_FILE.test(module.file))
        .map((module) => relative(root, module.file))
        .toSorted();
    return { entries, files, issues };
}
const root = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const checked = process.argv[2] === undefined ? root : resolve(process.argv[2]);
const { entries, files, issues } = await stripOnly(checked);
process.stdout.write(`strip-only: ${entries.length} entry points run with plain node reach ${files.length} TypeScript modules\n`);
for (const { file, message } of issues)
    process.stderr.write(`${file}: ${message}\n`);
if (issues.length > 0 || entries.length === 0) {
    process.stderr.write(issues.length > 0
        ? `strip-only: ${issues.length} problem(s) loading these modules with plain node; keep TypeScript-only syntax (parameter properties, enums, namespaces, decorators) out of them\n`
        : "strip-only: found no module run with plain node\n");
    process.exitCode = 1;
}
