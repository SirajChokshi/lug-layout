import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { generatedInputProblems, generatedInputs } from "./generated-inputs.ts";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const problems = await generatedInputProblems(generatedInputs(process.argv.slice(2)), repoRoot);
if (problems.length > 0) {
  const heading =
    problems.length === 1
      ? "A generated input these tests read isn't ready:"
      : `${problems.length} generated inputs these tests read aren't ready:`;
  process.stderr.write(`${heading}\n${problems.map((problem) => `- ${problem}\n`).join("")}`);
  process.exitCode = 1;
}
