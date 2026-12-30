/** One finding of `scriptc coverage --print=diagnostics`. */
export interface Finding {
  code: string
  /** Such as `unsupported`, `divergence` (does not behave as in Node) or `performance`. */
  category: string
  severity: string
  /** `deferred` marks a statement that compiles but throws when it runs. */
  scope: string
  file: string
  line: number
  column: number
  message: string
  hint?: string
}

/** Whether a finding fails the check. The rule is explained in CLAUDE.md, "Native check". */
export function isRefused({ severity, category, scope, file }: Finding): boolean {
  const isDependency = file.split(/[\\/]/).includes("node_modules")
  return severity === "error"
    ? !(isDependency && scope === "unreached")
    : !isDependency && category !== "performance"
}
