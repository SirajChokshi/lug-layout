interface DryRun {
  readonly tasks: ReadonlyArray<{ readonly hash: string }>;
}

export function outdatedOutputs(
  files: ReadonlyArray<string>,
  dryRun: string,
): ReadonlyArray<string> {
  const { tasks } = JSON.parse(dryRun) as DryRun;
  if (tasks.length === 0) throw new Error("turbo's dry run lists no tasks");
  return files.filter((file) => !tasks.some(({ hash }) => file.startsWith(hash)));
}
