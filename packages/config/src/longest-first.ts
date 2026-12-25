import { relative } from "node:path";
import { BaseSequencer, type TestSpecification } from "vitest/node";

function moduleSeconds(
  { moduleId, project }: TestSpecification,
  seconds: Readonly<Record<string, number>>,
): number {
  return seconds[relative(project.config.root, moduleId)] ?? 0;
}

export function longestFirst(seconds: Readonly<Record<string, number>>) {
  return class LongestFirst extends BaseSequencer {
    override async sort(specs: TestSpecification[]): Promise<TestSpecification[]> {
      return specs.toSorted((a, b) => moduleSeconds(b, seconds) - moduleSeconds(a, seconds));
    }
  };
}
