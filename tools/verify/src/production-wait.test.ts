import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { env } from "node:process";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const STEP = "Wait until Production serves this build";
const THIS_BUILD = '<script type="module" src="/assets/index-new.js"></script>';

const FAKE_CURL = `#!/bin/bash
read -r asked < asked
echo $((asked + 1)) > asked
answers=$(< answers)
case "\${answers:$((asked % \${#answers})):1}" in
  n) echo '${THIS_BUILD}' ;;
  o) echo '<script type="module" src="/assets/index-old.js"></script>' ;;
  *) exit 22 ;;
esac
`;

let root = "";
let waitForProduction = "";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "production-wait-"));
  mkdirSync(join(root, "bin"));
  writeFileSync(join(root, "bin", "curl"), FAKE_CURL);
  chmodSync(join(root, "bin", "curl"), 0o755);
  symlinkSync("/bin/true", join(root, "bin", "sleep"));
  mkdirSync(join(root, "apps", "web", "dist"), { recursive: true });
  writeFileSync(join(root, "apps", "web", "dist", "index.html"), THIS_BUILD);
  waitForProduction = execFileSync(
    "python3",
    [
      "-c",
      "import sys,yaml; print(next(s['run'] for s in yaml.safe_load(open(sys.argv[1]))['jobs']['app']['steps'] if s.get('name') == sys.argv[2]))",
      join(repoRoot, ".github", "workflows", "deploy.yml"),
      STEP,
    ],
    { encoding: "utf8" },
  );
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

it.each([
  { edge: "every location has the new app", answers: "n", passes: true, asked: 10 },
  {
    edge: "one location still answers with the old app after the first new answer",
    answers: `ooonnno${"n".repeat(20)}`,
    passes: true,
    asked: 17,
  },
  {
    edge: "a request fails among the new answers",
    answers: `nnnnnnnnnx${"n".repeat(20)}`,
    passes: true,
    asked: 20,
  },
  { edge: "one location keeps the old app", answers: "nnnnnnnnno", passes: false, asked: 100 },
])(
  "waits for ten new answers in a row before it checks Production, when $edge",
  ({ answers, passes, asked }) => {
    writeFileSync(join(root, "answers"), answers);
    writeFileSync(join(root, "asked"), "0\n");

    const run = spawnSync("bash", ["-e", "-c", waitForProduction], {
      cwd: root,
      encoding: "utf8",
      env: {
        ...env,
        PATH: `${join(root, "bin")}:${env["PATH"]}`,
        PRODUCTION_URL: "https://app.example/",
      },
    });

    expect({
      passes: run.status === 0,
      asked: Number(readFileSync(join(root, "asked"), "utf8")),
    }).toEqual({ passes, asked });
    expect(run.stdout.includes("::error::https://app.example/ still doesn't serve")).toBe(!passes);
  },
);
