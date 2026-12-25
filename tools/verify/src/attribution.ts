export interface Commit {
  readonly sha: string;
  readonly people: ReadonlyArray<string>;
  readonly message: string;
}

const CLAUDE = /claude|anthropic/i;
const CREDIT_LINES = [
  /^co-authored-by:.*(?:claude|anthropic)/im,
  /^claude-session:/im,
  /generated (?:with|by) \[?claude/im,
];

function creditsClaude(text: string): boolean {
  return CREDIT_LINES.some((line) => line.test(text));
}

export function creditProblems(commits: ReadonlyArray<Commit>): ReadonlyArray<string> {
  return commits.flatMap(({ sha, people, message }) => {
    const commit = sha.slice(0, 12);
    const found: string[] = [];
    if (people.some((person) => CLAUDE.test(person))) {
      found.push(`${commit} is authored or committed as Claude`);
    }
    if (creditsClaude(message)) found.push(`${commit}'s message credits Claude`);
    return found;
  });
}
