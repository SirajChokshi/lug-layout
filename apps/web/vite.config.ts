import react from "@vitejs/plugin-react";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  build,
  defineConfig,
  loadEnv,
  type Connect,
  type HtmlTagDescriptor,
  type Plugin,
} from "vite";
import {
  BUNDLE_MANIFEST_FILE_PATTERN,
  EDITOR_LOD,
  INLINE_HANDLERS,
  PANEL_LAYOUT_STORAGE_KEY,
  PANEL_LAYOUT_VERSION,
} from "@brr/client/startup-shell";
import {
  contentSecurityPolicy,
  headerRulesOf,
  headersFor,
  HEADERS_FILE,
  inlineScriptsOf,
  originsOf,
  PINNED_FILES_ORIGIN,
  servedHeaders,
  THIS_MACHINE,
} from "./page-headers.ts";
import { TRADEMARK_DISCLAIMER } from "./src/disclaimer.ts";

const appRoot = fileURLToPath(new URL(".", import.meta.url));
const startersRoot = fileURLToPath(new URL("./starters/", import.meta.url));
const assetBundleRoot = fileURLToPath(new URL("../../tools/asset-pipeline/dist", import.meta.url));
const inputKeyCli = fileURLToPath(
  new URL("../../tools/asset-pipeline/src/input-key-cli.ts", import.meta.url),
);
const libraryBakeRoot = fileURLToPath(new URL("../../.cache/library-bake", import.meta.url));
const LIBRARY_BAKE_PATH = /^\/library-bake\/(?<file>(?:[\w.-]+\/)?[\w.-]+)$/u;
const HTTP_NOT_FOUND = 404;
const BUNDLE_PATH = /^\/bundle\/[^/]+\/(?<file>.+)$/u;
const CONTENT_ADDRESSED_FILE = /\.[0-9a-f]{16}\.(?:glb|json|wasm|png|bin)$/u;
const WASM_MODULE = /\.wasm$/u;
const WASM_MODULE_URL =
  /new URL\(\s*"(?<specifier>@brr\/[\w-]+-wasm\/[\w.-]+\.wasm)"\s*,\s*import\.meta\.url\s*\)/gu;
const PRODUCTION_BUILD = Boolean(process.env["BRR_PRODUCTION_BUILD"]);
const BUILD_WASM_MODULES = 'pnpm --filter "@brr/web^..." --if-present run build';
const ABSOLUTE_HTTP_URL = /^https?:\/\//u;
const ldrawLibraryConfig = new URL("../../infra/cloudflare/ldraw-library.json", import.meta.url);
const headersTemplate = new URL(`./${HEADERS_FILE}`, import.meta.url);
const PAGE = "index.html";
const MANIFEST_FILE = "manifest.json";
const IMMUTABLE = "public, max-age=31536000, immutable";
const REVALIDATE = "no-cache";
const DISCLAIMER_SLOT = "%TRADEMARK_DISCLAIMER%";
const HTML_ESCAPES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
};

function htmlText(text: string): string {
  return text.replace(/[&<>"]/gu, (char) => HTML_ESCAPES[char] ?? char);
}

interface RemoteBundle {
  readonly baseUrl: string;
  readonly manifestFile: string;
}

function bundleIndexWarmUp({ baseUrl, manifestFile }: RemoteBundle): HtmlTagDescriptor[] {
  const base = new URL(baseUrl.replace(/\/?$/u, "/"));
  const manifest = JSON.stringify(new URL(`${EDITOR_LOD}/${manifestFile}`, base).href);
  const warmUp = `fetch(${manifest}).then((r) => r.arrayBuffer()).catch(() => null);`;
  return [
    {
      tag: "link",
      attrs: { rel: "preconnect", href: base.origin, crossorigin: true },
      injectTo: "head-prepend",
    },
    { tag: "script", children: warmUp, injectTo: "head-prepend" },
  ];
}

const shellBeforeTheApp: HtmlTagDescriptor = {
  tag: "script",
  injectTo: "body",
  children: `(() => {
  const shell = document.querySelector(".startup-shell");
  try {
    let display = {};
    try {
      display = JSON.parse(localStorage.getItem("brr.accessibility")) || {};
    } catch {}
    const root = document.documentElement;
    const systemScale = Math.min(2, Math.max(1, (parseFloat(getComputedStyle(root).fontSize) || 16) / 16));
    const scale = display.text === "standard" ? 1 : display.text === "large" ? 1.25 : display.text === "extra-large" ? 1.5 : systemScale;
    if (scale > 1) {
      root.dataset.textSize = "large";
      root.style.setProperty("--text-scale", String(scale));
    }
    const contrast = display.contrast === "on" || (display.contrast !== "off" && (matchMedia("(prefers-contrast: more)").matches || matchMedia("(forced-colors: active)").matches));
    const motion = display.motion === "on" || (display.motion !== "off" && matchMedia("(prefers-reduced-motion: reduce)").matches);
    root.dataset.contrast = contrast ? "high" : "standard";
    root.dataset.motion = motion ? "reduced" : "standard";
  } catch {}
  try {
    const panels = JSON.parse(localStorage.getItem(${JSON.stringify(PANEL_LAYOUT_STORAGE_KEY)}));
    if (panels?.version === ${PANEL_LAYOUT_VERSION}) {
      if (panels.library === false) shell.dataset.library = "folded";
      if (panels.side === false) shell.dataset.side = "folded";
    }
  } catch {}
  const sameOrigin = (url) => url.startsWith(location.origin + "/");
  const thisPage = document.URL.split("#")[0];
  const appScriptFailed = (event) => event.target instanceof HTMLScriptElement && event.target.type === "module" && sameOrigin(event.target.src);
  const scriptFile = (event) => event.filename.split(" line ")[0].split("#")[0];
  const appThrew = (event) => event instanceof ErrorEvent && sameOrigin(event.filename) && scriptFile(event) !== thisPage;
  addEventListener("error", function appCouldNotStart(event) {
    if (!shell.isConnected || !(appScriptFailed(event) || appThrew(event))) return;
    removeEventListener("error", appCouldNotStart, true);
    shell.removeAttribute("aria-busy");
    shell.querySelector(".startup-loading").hidden = true;
    const failed = shell.querySelector(".startup-failed");
    failed.querySelector(".startup-failed-detail").textContent = event.error instanceof Error ? event.error.message : "";
    failed.hidden = false;
  }, true);
})();`,
};

function startupShell(bundle: RemoteBundle | null): Plugin {
  return {
    name: "brr-startup-shell",
    transformIndexHtml: {
      order: "pre",
      handler(html, context) {
        if (context.path === "/setup-checklist/index.html") return html;
        if (!html.includes(DISCLAIMER_SLOT)) {
          throw new Error(`index.html needs ${DISCLAIMER_SLOT} in its startup shell's status bar`);
        }
        return {
          html: html.replace(DISCLAIMER_SLOT, htmlText(TRADEMARK_DISCLAIMER)),
          tags: [...(bundle === null ? [] : bundleIndexWarmUp(bundle)), shellBeforeTheApp],
        };
      },
    },
  };
}

function bundleCacheControl(pathname: string): string | undefined {
  const file = BUNDLE_PATH.exec(pathname)?.groups?.["file"];
  if (file === undefined) return undefined;
  if (file === MANIFEST_FILE) return REVALIDATE;
  return CONTENT_ADDRESSED_FILE.test(file) ? IMMUTABLE : undefined;
}

const applyBundleCacheControl: Connect.NextHandleFunction = (request, response, next) => {
  const cacheControl = bundleCacheControl(new URL(request.url ?? "/", "http://localhost").pathname);
  if (cacheControl !== undefined) response.setHeader("Cache-Control", cacheControl);
  next();
};

const serveLibraryBake: Connect.NextHandleFunction = (request, response, next) => {
  const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
  const file = LIBRARY_BAKE_PATH.exec(pathname)?.groups?.["file"];
  if (file === undefined || file.split("/").some((segment) => segment.startsWith("."))) {
    next();
    return;
  }
  readFile(join(libraryBakeRoot, file)).then(
    (bytes) => {
      response.setHeader("Cache-Control", IMMUTABLE);
      response.end(bytes);
    },
    () => {
      response.statusCode = HTTP_NOT_FOUND;
      response.end();
    },
  );
};

const libraryBakeFiles: Plugin = {
  name: "brr-library-bake-files",
  configureServer(server) {
    server.middlewares.use(serveLibraryBake);
  },
  configurePreviewServer(server) {
    server.middlewares.use(serveLibraryBake);
  },
};

const wasmModulesBuilt: Plugin = {
  name: "brr-wasm-modules-built",
  enforce: "pre",
  async transform(code, id) {
    for (const match of code.matchAll(WASM_MODULE_URL)) {
      const specifier = match.groups?.["specifier"];
      if (specifier === undefined) continue;
      const resolved = await this.resolve(specifier, id);
      if (resolved === null || !existsSync(resolved.id)) {
        this.error(`${specifier} isn't built: run ${BUILD_WASM_MODULES}`);
      }
    }
    return null;
  },
};

const DEFERRED_PANELS_FILE_SLOT = "%BRR_DEFERRED_PANELS_FILE%";
const deferredPanelsModule = fileURLToPath(
  new URL("../../packages/ui/src/deferred-panels.ts", import.meta.url),
);

const deferredPanelsFile: Plugin = {
  name: "brr-deferred-panels-file",
  apply: "build",
  config: () => ({
    define: {
      "import.meta.env.BRR_DEFERRED_PANELS_FILE": JSON.stringify(DEFERRED_PANELS_FILE_SLOT),
    },
  }),
  renderChunk(code, _chunk, _options, { chunks }) {
    if (!code.includes(DEFERRED_PANELS_FILE_SLOT)) return null;
    const panels = Object.values(chunks).find(
      (chunk) => chunk.isDynamicEntry && chunk.facadeModuleId === deferredPanelsModule,
    );
    if (panels === undefined) {
      this.error(`${deferredPanelsModule} is in no chunk of its own, so the app can't name it`);
    }
    return { code: code.replaceAll(DEFERRED_PANELS_FILE_SLOT, panels.fileName), map: null };
  },
};

const bundleCacheHeaders: Plugin = {
  name: "brr-bundle-cache-headers",
  configurePreviewServer(server) {
    server.middlewares.use(applyBundleCacheControl);
  },
};

const OFFLINE_WORKER_SOURCE = fileURLToPath(new URL("./src/offline-worker.ts", import.meta.url));
const OFFLINE_WORKER_PATH = "/offline-worker.js";
const OFFLINE_SHELL_SLOT = /\bOFFLINE_SHELL\b/gu;
const GITHUB_RAW_ROOT = "https://raw.githubusercontent.com/";

function directoryUrl(url: string): string {
  return url.replace(/\/?$/u, "/");
}

function offlineDataRoots(env: Record<string, string>, remote: RemoteBundle | null): string[] {
  const bucket = remote === null ? "/" : directoryUrl(remote.baseUrl);
  const ldraw = env["VITE_LDRAW_LIBRARY_BASE_URL"] ?? "";
  const roots = [
    ...(remote === null
      ? ["/bundle/", "/library-bake/", "/library-connectors/", "/shadow-library/"]
      : [bucket]),
    ...[
      "VITE_LIBRARY_BAKE_BASE_URL",
      "VITE_LIBRARY_CONNECTORS_BASE_URL",
      "VITE_SHADOW_LIBRARY_BASE_URL",
    ].flatMap((name) => {
      const value = env[name];
      return value === undefined || value === "" ? [] : [directoryUrl(value)];
    }),
    GITHUB_RAW_ROOT,
    ...(ldraw === "" ? [] : [directoryUrl(ldraw)]),
  ];
  return [...new Set(roots)];
}

async function bundledOfflineWorker(): Promise<string> {
  const output = await build({
    configFile: false,
    logLevel: "silent",
    build: {
      write: false,
      target: "es2022",
      rolldownOptions: {
        input: OFFLINE_WORKER_SOURCE,
        output: { format: "es", codeSplitting: false },
      },
    },
  });
  const results = Array.isArray(output) ? output : [output];
  for (const result of results) {
    if (!("output" in result)) continue;
    for (const chunk of result.output) {
      if (chunk.type === "chunk" && chunk.isEntry) return chunk.code;
    }
  }
  throw new Error("the offline worker did not bundle");
}

function offlineShell(dataRoots: readonly string[]): Plugin {
  let bundled = "";
  return {
    name: "brr-offline-shell",
    apply: "build",
    async buildStart() {
      bundled = await bundledOfflineWorker();
    },
    transform: {
      order: "pre",
      handler(code) {
        return code.includes('"./offline-worker.ts"')
          ? code.replace(
              'new URL("./offline-worker.ts", import.meta.url)',
              `new URL(${JSON.stringify(OFFLINE_WORKER_PATH)}, location.href)`,
            )
          : null;
      },
    },
    generateBundle: {
      order: "post",
      handler(_, bundle) {
        const files = Object.keys(bundle);
        const shell = [
          "/index.html",
          ...files
            .filter((file) => file.startsWith("assets/"))
            .map((file) => `/${encodeURI(file)}`)
            .toSorted(),
        ];
        const slots = bundled.match(OFFLINE_SHELL_SLOT) ?? [];
        if (slots.length === 0) throw new Error("the offline worker has no OFFLINE_SHELL slot");
        const version = createHash("sha256")
          .update(JSON.stringify({ shell, dataRoots }))
          .digest("hex")
          .slice(0, 16);
        const patched = bundled.replace(
          OFFLINE_SHELL_SLOT,
          JSON.stringify({ version, shell, dataRoots }),
        );
        this.emitFile({ type: "asset", fileName: OFFLINE_WORKER_PATH.slice(1), source: patched });
      },
    },
  };
}

function setupChecklistOffline(): Plugin {
  let worker = "";
  return {
    name: "brr-setup-checklist-offline",
    apply: "build",
    async buildStart() {
      const output = await build({
        configFile: false,
        logLevel: "silent",
        build: {
          write: false,
          target: "es2022",
          rolldownOptions: {
            input: join(appRoot, "../../packages/client/src/plan/setup-checklist-worker.ts"),
            output: { format: "es", codeSplitting: false },
          },
        },
      });
      for (const result of Array.isArray(output) ? output : [output]) {
        if (!("output" in result)) continue;
        for (const chunk of result.output) {
          if (chunk.type === "chunk" && chunk.isEntry) worker = chunk.code;
        }
      }
      if (worker === "") throw new Error("the setup checklist worker did not bundle");
    },
    transform: {
      order: "pre",
      handler(code) {
        return code.includes('"./setup-checklist-worker.ts"')
          ? code.replace(
              'new URL("./setup-checklist-worker.ts", import.meta.url)',
              'new URL("/setup-checklist/worker.js", location.href)',
            )
          : null;
      },
    },
    generateBundle: {
      order: "post",
      handler(_, bundle) {
        const page = bundle["setup-checklist/index.html"];
        if (page?.type !== "asset") throw new Error("the setup checklist page is missing");
        const files = new Set<string>(["/setup-checklist/"]);
        const visited = new Set<string>();
        const add = (file: string): void => {
          if (visited.has(file)) return;
          visited.add(file);
          files.add(`/${encodeURI(file)}`);
          const item = bundle[file];
          if (item?.type !== "chunk") return;
          for (const imported of [...item.imports, ...item.dynamicImports]) add(imported);
          for (const css of item.viteMetadata?.importedCss ?? []) add(css);
          for (const asset of item.viteMetadata?.importedAssets ?? []) add(asset);
        };
        for (const match of String(page.source).matchAll(/(?:src|href)="\/(assets\/[^"]+)"/gu)) {
          if (match[1] !== undefined) add(match[1]);
        }
        const listed = [...files].toSorted();
        const version = createHash("sha256")
          .update(String(page.source))
          .update(JSON.stringify(listed))
          .update(worker)
          .digest("hex")
          .slice(0, 16);
        this.emitFile({
          type: "asset",
          fileName: "setup-checklist/worker.js",
          source: worker.replaceAll("CHECKLIST_SHELL", JSON.stringify({ version, files: listed })),
        });
      },
    },
  };
}

function pageHeaders(env: Record<string, string>, bundle: RemoteBundle | null): Plugin {
  const bucket = bundle === null ? [THIS_MACHINE] : originsOf([bundle.baseUrl]);
  const fetched = [
    ...bucket,
    PINNED_FILES_ORIGIN,
    ...originsOf([
      env["VITE_LDRAW_LIBRARY_BASE_URL"],
      env["VITE_LIBRARY_BAKE_BASE_URL"],
      env["VITE_LIBRARY_CONNECTORS_BASE_URL"],
      env["VITE_SHADOW_LIBRARY_BASE_URL"],
      env["VITE_CATALOG_API_BASE_URL"],
    ]),
  ];
  return {
    name: "brr-page-headers",
    enforce: "post",
    async generateBundle(_options, files) {
      const page = files[PAGE];
      if (page?.type !== "asset") {
        throw new Error(
          `the build wrote no ${PAGE} whose inline scripts ${HEADERS_FILE} can allow`,
        );
      }
      const policy = await contentSecurityPolicy({
        inlineScripts: inlineScriptsOf(Buffer.from(page.source).toString("utf8")),
        inlineHandlers: INLINE_HANDLERS,
        fetched,
        pictured: bucket,
      });
      this.emitFile({
        type: "asset",
        fileName: HEADERS_FILE,
        source: servedHeaders(readFileSync(headersTemplate, "utf8"), policy),
      });
    },
    configurePreviewServer(server) {
      const built = resolve(server.config.root, server.config.build.outDir, HEADERS_FILE);
      if (!existsSync(built)) return;
      const rules = headerRulesOf(readFileSync(built, "utf8"));
      server.middlewares.use((request, response, next) => {
        const { pathname } = new URL(request.url ?? "/", "http://localhost");
        for (const [name, value] of headersFor(rules, pathname)) response.setHeader(name, value);
        next();
      });
    },
  };
}

function remoteBundleOf(env: Record<string, string>): RemoteBundle | null {
  const baseUrl = env["VITE_BUNDLE_BASE_URL"] ?? "";
  const remote = ABSOLUTE_HTTP_URL.test(baseUrl);
  if (PRODUCTION_BUILD && !remote) {
    throw new Error("production builds load the part bundle from R2: set VITE_BUNDLE_BASE_URL");
  }
  if (!remote) return null;
  const manifestFile = env["VITE_BUNDLE_MANIFEST_FILE"] ?? "";
  const pinned = BUNDLE_MANIFEST_FILE_PATTERN.test(manifestFile);
  if (manifestFile === "" || (PRODUCTION_BUILD && !pinned)) {
    throw new Error(
      `VITE_BUNDLE_MANIFEST_FILE must name the manifest of the bundle built from this commit, which \`node tools/asset-pipeline/src/input-key-cli.ts manifest-file\` prints; it is "${manifestFile}"`,
    );
  }
  return { baseUrl, manifestFile };
}

function localManifestFile(): string {
  const manifestFile = execFileSync(process.execPath, [inputKeyCli, "manifest-file"], {
    encoding: "utf8",
  }).trim();
  if (!existsSync(join(assetBundleRoot, "bundle", EDITOR_LOD, manifestFile))) {
    throw new Error(
      `tools/asset-pipeline/dist/bundle holds no bundle built from this checkout's inputs (${EDITOR_LOD}/${manifestFile}): run pnpm --filter @brr/asset-pipeline build`,
    );
  }
  return manifestFile;
}

function ldrawLibraryPublished(): boolean {
  const config = JSON.parse(readFileSync(ldrawLibraryConfig, "utf8")) as {
    readonly public_base_url?: string | null;
  };
  return typeof config.public_base_url === "string" && config.public_base_url !== "";
}

function requireRemoteLdrawLibrary(env: Record<string, string>): void {
  if (!PRODUCTION_BUILD || !ldrawLibraryPublished()) return;
  if (!ABSOLUTE_HTTP_URL.test(env["VITE_LDRAW_LIBRARY_BASE_URL"] ?? "")) {
    throw new Error(
      "ldraw-library.json has a public_base_url, so production builds read LDraw library files from R2: set VITE_LDRAW_LIBRARY_BASE_URL (docs/ldraw-library.md)",
    );
  }
}

export default defineConfig(({ mode, isPreview }) => {
  const env = loadEnv(mode, appRoot, "VITE_");
  requireRemoteLdrawLibrary(env);
  const remote = remoteBundleOf(env);
  const shell = startupShell(remote);
  const headers = pageHeaders(env, remote);
  return {
    define:
      remote === null && isPreview !== true
        ? { "import.meta.env.VITE_BUNDLE_MANIFEST_FILE": JSON.stringify(localManifestFile()) }
        : {},
    plugins:
      remote === null
        ? [
            react(),
            wasmModulesBuilt,
            bundleCacheHeaders,
            libraryBakeFiles,
            shell,
            deferredPanelsFile,
            offlineShell(offlineDataRoots(env, remote)),
            setupChecklistOffline(),
            headers,
          ]
        : [
            react(),
            wasmModulesBuilt,
            bundleCacheHeaders,
            shell,
            deferredPanelsFile,
            offlineShell(offlineDataRoots(env, remote)),
            setupChecklistOffline(),
            headers,
          ],
    worker: { plugins: () => [wasmModulesBuilt] },
    publicDir: remote === null ? assetBundleRoot : false,
    build: {
      target: "es2022",
      rolldownOptions: {
        input: {
          index: join(appRoot, "index.html"),
          setupChecklist: join(appRoot, "setup-checklist/index.html"),
        },
      },
      assetsInlineLimit: (file: string) =>
        file.startsWith(startersRoot) || WASM_MODULE.test(file) ? false : undefined,
    },
  };
});
