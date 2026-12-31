// The values that a file gives to the parameters of its SQL.
import type { Dialect } from "../core/index.ts"
import { namedParameters } from "../sql/parameters.ts"

/** The value of a parameter when the command line gives none. */
export interface ParameterDefault {
  readonly name: string
  /** Null when there is none. */
  readonly value: string | null
}

/**
 * Adds defaults to values written as `name=value`. A value that was given wins, then the first
 * default. Defaults that the SQL does not use are left out, since they are not a mistake.
 */
export function withDefaults(
  sql: string,
  given: readonly string[],
  defaults: readonly ParameterDefault[],
  dialect: Dialect,
): string[] {
  const params = [...given]
  for (const name of namedParameters(sql, dialect)) {
    const value = defaults.find((each) => each.name === name && each.value !== null)?.value
    if (
      value !== undefined &&
      value !== null &&
      !given.some((each) => startsWithName(each, name))
    ) {
      params.push(`${name}=${value}`)
    }
  }
  return params
}

function startsWithName(param: string, name: string): boolean {
  return param.startsWith(`${name}=`)
}
