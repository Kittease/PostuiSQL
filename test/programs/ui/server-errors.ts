// The errors of a server: the interface and the command line read what they mean from the class that
// every engine extends.
import { exitCodeOf } from "../../../src/cli/errors.ts"
import { applyProblemOf, isCancelled, PgError, ServerError } from "../../../src/core/index.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "25006 read-only error false 1",
  "28P01 wrong-password error false 3",
  "28000 login error false 3",
  "57014 cancelled error true 1",
  "42501 permission permission false 1",
  "23505 constraint constraint false 1",
  "22P02 value constraint false 1",
  "42P01 other error false 1",
]

function tell(error: unknown): void {
  if (error instanceof ServerError) {
    const { code, problem } = error
    console.log(code, problem, applyProblemOf(error), isCancelled(error), exitCodeOf(error))
    console.log(error.name, error.message, error.position ?? "-", error.where ?? "-")
  }
}

export async function run(): Promise<void> {
  for (const code of ["25006", "28P01", "28000", "57014", "42501", "23505", "22P02", "42P01"]) {
    try {
      throw new PgError({ severity: "ERROR", code, message: `no ${code}`, position: 3 })
    } catch (error) {
      tell(error)
    }
  }
}
