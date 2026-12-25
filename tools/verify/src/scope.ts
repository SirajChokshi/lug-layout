export interface Scope {
  readonly verify: boolean;
  readonly code: boolean;
  readonly rust: boolean;
  readonly pipeline: boolean;
  readonly e2e: boolean;
  readonly libraryConnectors: boolean;
  readonly libraryBake: boolean;
}

export function parseScope(output: string): Scope {
  const values = new Map(
    output
      .trim()
      .split("\n")
      .map((line) => {
        const at = line.indexOf("=");
        return [line.slice(0, at), line.slice(at + 1)] as const;
      }),
  );
  const flag = (name: string): boolean => {
    const value = values.get(name);
    if (value !== "true" && value !== "false") {
      throw new Error(`run-scope printed ${name}=${value}, not true or false`);
    }
    return value === "true";
  };
  return {
    verify: flag("verify"),
    code: flag("verify-code"),
    rust: flag("verify-rust"),
    pipeline: flag("verify-pipeline"),
    e2e: flag("e2e"),
    libraryConnectors: flag("library-connectors"),
    libraryBake: flag("library-bake"),
  };
}
