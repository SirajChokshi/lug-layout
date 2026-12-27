export class ImporterUnloaded extends Error {
  constructor(cause?: unknown) {
    super("the model importer didn't load; check your connection and try again", { cause });
  }
}

export class ImporterSilent extends ImporterUnloaded {}
