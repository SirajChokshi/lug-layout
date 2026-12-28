import { BundleLod } from "@brr/schema/bundle";
import { BUNDLE_POINTER_FILE } from "@brr/schema/bundle-pointer";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { bundleInputKey, remoteManifestFile } from "../bundle-key.ts";
import { httpReader } from "../library/ldraw-library.ts";
import {
  runPartBundleCompressionCommand,
  runPointerCommand,
  verifyServedManifest,
  type ServedScope,
} from "../publication/pinned-publication.ts";
import { waitUntilServed } from "../remote-bundle.ts";
import { liveAppProblems } from "./live-app.ts";
import { bundleBaseUrl } from "./live-bundles.ts";
import { formerAppManifests, partBundlePointer } from "./part-bundle-pointer.ts";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const storeConfigPath = join(repoRoot, "infra", "cloudflare", "part-bundles.json");
const SERVED_WAIT_MS = 5 * 60_000;
const SERVED_POLL_MS = 15_000;
const VERIFY_SERVED_FLAGS = ["--all", "--wait"];

const pointer = partBundlePointer(async () =>
  formerAppManifests(httpReader(await bundleBaseUrl(storeConfigPath))),
);

function pinnedManifestFile(): string {
  return remoteManifestFile(bundleInputKey(repoRoot));
}

async function verifyServedCommand(flags: ReadonlyArray<string>): Promise<void> {
  const unknown = flags.filter((flag) => !VERIFY_SERVED_FLAGS.includes(flag));
  if (unknown.length > 0) {
    throw new Error(
      `verify-served takes ${VERIFY_SERVED_FLAGS.join(", ")}; it does not take ${unknown.join(", ")}`,
    );
  }
  const scope: ServedScope = flags.includes("--all") ? "all" : "indexes";
  const manifestFile = pinnedManifestFile();
  const baseUrl = await bundleBaseUrl(storeConfigPath);
  if (flags.includes("--wait")) {
    await waitUntilServed(baseUrl, BundleLod.options, manifestFile, {
      timeoutMs: SERVED_WAIT_MS,
      intervalMs: SERVED_POLL_MS,
      onWait: (missing) => process.stderr.write(`waiting for ${missing.join(", ")}\n`),
    });
  }
  const problems = await verifyServedManifest(pointer, httpReader(baseUrl), manifestFile, scope);
  if (problems.length > 0) {
    process.stderr.write(`${problems.join("\n")}\n`);
    process.exitCode = 1;
    return;
  }
  process.stdout.write(
    `${baseUrl}: ${manifestFile} for ${BundleLod.options.join(", ")}, the JSON files it reaches${scope === "all" ? " and every file they name" : ""} match their content addresses\n`,
  );
}

async function verifyLiveCommand(flags: ReadonlyArray<string>): Promise<void> {
  const wait = flags.length === 1 && flags[0] === "--wait";
  if (flags.length > 0 && !wait) {
    throw new Error(`verify-live takes --wait; it does not take ${flags.join(", ")}`);
  }
  const appUrl = process.env["PRODUCTION_URL"];
  if (!appUrl) throw new Error("set PRODUCTION_URL to the app whose bundle to check");
  const baseUrl = await bundleBaseUrl(storeConfigPath);
  const deadline = Date.now() + SERVED_WAIT_MS;
  for (;;) {
    const response = await fetch(appUrl);
    if (!response.ok) throw new Error(`GET ${appUrl} failed with ${response.status}`);
    const problems = await liveAppProblems(
      appUrl,
      await response.text(),
      baseUrl,
      httpReader(baseUrl),
    );
    if (problems.length === 0) break;
    const remaining = deadline - Date.now();
    if (wait && remaining > 0) {
      process.stderr.write(`waiting for Production: ${problems.join("; ")}\n`);
      await sleep(Math.min(SERVED_POLL_MS, remaining));
      continue;
    }
    const annotation = process.env["GITHUB_ACTIONS"] ? "::error::" : "";
    process.stdout.write(problems.map((problem) => `${annotation}${problem}\n`).join(""));
    process.exitCode = 1;
    return;
  }
  process.stdout.write(
    `${appUrl} pins the bundle ${BUNDLE_POINTER_FILE} names at ${baseUrl}, and every LOD's manifest is served\n`,
  );
}

const pointerCommands = {
  storeConfigPath,
  pointer,
  readPin: async () => pinnedManifestFile(),
  manifestOf: (manifestFile: string) => manifestFile,
};

const command = process.argv[2];
switch (command) {
  case "compress":
  case "compressed":
    await runPartBundleCompressionCommand(pointerCommands, process.argv.slice(2));
    break;
  case "verify-served":
    await verifyServedCommand(process.argv.slice(3));
    break;
  case "verify-live":
    await verifyLiveCommand(process.argv.slice(3));
    break;
  case "point":
  case "current":
  case "verify-pointer":
  case "prune":
    await runPointerCommand(pointerCommands, process.argv.slice(2));
    break;
  default:
    process.stderr.write(
      "usage: pointer/cli.ts verify-served [--all] [--wait] | verify-live [--wait] | compress | compressed | point | current | verify-pointer [--all] [--wait] | prune [--dry-run]\n",
    );
    process.exitCode = 2;
}
