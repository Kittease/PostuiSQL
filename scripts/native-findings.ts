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

/** Where a type alias is an array of itself, such as `type Json = string | Json[]`. */
export interface SelfArray {
  name: string
  line: number
}

/**
 * Finds the type aliases that hold an array of themselves outside of an object type. scriptc 0.6.0
 * never stops following them. It recovers on macOS and Linux, but on Windows it crashes, so only
 * this search makes the check fail everywhere: https://github.com/vercel-labs/scriptc/issues/5611
 */
export function findSelfArrays(source: string): SelfArray[] {
  const found: SelfArray[] = []
  for (const match of source.matchAll(/^(?:export )?type (\w+)(?:<[^=]*>)? =/gm)) {
    const [start, name = ""] = match
    const rest = source.slice(match.index + start.length)
    // An alias ends where the next statement starts, at the beginning of a line.
    const end = rest.search(/\n(?=[^\s|&})\]])/)
    let body = (end === -1 ? rest : rest.slice(0, end)).replace(/\/\/.*/g, "")
    for (let outer = ""; outer !== body; ) {
      outer = body
      body = body.replace(/\{[^{}]*\}/g, "")
    }
    if (new RegExp(`\\b${name}\\[\\]|Array<${name}>`).test(body)) {
      found.push({ name, line: source.slice(0, match.index).split("\n").length })
    }
  }
  return found
}

/** Says why scriptc stopped without a message, or returns null when it did not crash. */
export function describeCrash(status: number | null): string | null {
  // 0xC00000FD, STATUS_STACK_OVERFLOW.
  return status === 0xc00000fd
    ? 'scriptc itself crashed with a stack overflow. See "Native check" in CLAUDE.md.'
    : null
}
