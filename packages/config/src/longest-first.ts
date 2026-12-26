import { relative } from "node:path";
import { BaseSequencer, type TestSpecification } from "vitest/node";

export type SecondsOf = (project: string, file: string) => number;

export function longestFirst(secondsOf: SecondsOf) {
  const seconds = ({ moduleId, project }: TestSpecification): number =>
    secondsOf(project.name, relative(project.config.root, moduleId));
  return class LongestFirst extends BaseSequencer {
    override async sort(specs: TestSpecification[]): Promise<TestSpecification[]> {
      return specs.toSorted((a, b) => seconds(b) - seconds(a));
    }
  };
}
