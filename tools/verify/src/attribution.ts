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
  /https:\/\/claude\.ai\/code/i,
];
const OWNER = /^Siraj Chokshi <(?:\d+\+)?SirajChokshi@users\.noreply\.github\.com>$/;
const MERGED_ON_GITHUB = "GitHub <noreply@github.com>";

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

export function ownerProblems(commits: ReadonlyArray<Commit>): ReadonlyArray<string> {
  return commits.flatMap(({ sha, people: [author = "", committer = ""] }) => {
    const commit = sha.slice(0, 12);
    const found: string[] = [];
    if (!OWNER.test(author)) found.push(`${commit}'s author is ${author}`);
    if (!OWNER.test(committer) && committer !== MERGED_ON_GITHUB) {
      found.push(`${commit}'s committer is ${committer}`);
    }
    return found;
  });
}
