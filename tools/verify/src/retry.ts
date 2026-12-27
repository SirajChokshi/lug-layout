export const RETRY_BRANCH_PREFIX = "land-retry/";

const ONLY = /^Only: (.+)$/m;
const BETWEEN = "; ";

export function retryNote(jobs: ReadonlyArray<string>): string {
  return `Only: ${jobs.join(BETWEEN)}`;
}

export function jobsToRunAgain<Job extends { readonly name: string }>(
  branch: string,
  message: string,
  jobs: ReadonlyArray<Job>,
): ReadonlyArray<Job> {
  if (!branch.startsWith(RETRY_BRANCH_PREFIX)) return jobs;
  const named = ONLY.exec(message)?.[1]?.split(BETWEEN);
  if (named === undefined) {
    throw new Error(
      `a push to ${RETRY_BRANCH_PREFIX} names the jobs to run again in an Only: line`,
    );
  }
  const unknown = named.filter((name) => jobs.every((job) => job.name !== name));
  if (unknown.length > 0) {
    throw new Error(`this change has no job named ${unknown.join(BETWEEN)} to run again`);
  }
  return jobs.filter(({ name }) => named.includes(name));
}
