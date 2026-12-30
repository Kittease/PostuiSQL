// What the commands about snippets and reports share: finding what is saved in files, by name.
import { type FileKind, pathOfItem } from "../config/scoped-files.ts"
import {
  type ConfigProblem,
  findByName,
  type Loaded,
  type ScopedRef,
  type Snippet,
} from "../core/index.ts"
import type { CommandContext } from "./context.ts"
import { usageError } from "./errors.ts"
import type { ParameterDefault } from "./parameters.ts"
import { closest } from "./suggest.ts"

/**
 * Keeps the items that a name can stand for: without those of the user that the repository hides.
 * What is wrong in the files goes to stderr.
 */
export async function usableItems<T extends ScopedRef>(
  context: CommandContext,
  { value, problems }: Loaded<readonly T[]>,
): Promise<readonly T[]> {
  await warn(context, problems)
  return value.filter((item) => findByName(value, item.name)?.scope === item.scope)
}

/**
 * Finds an item by name, in the repository first. Only what is wrong in its own file goes to
 * stderr. An unknown name is a mistake in the command line.
 */
export async function findItem<T extends ScopedRef>(
  context: CommandContext,
  kind: FileKind,
  { value, problems }: Loaded<readonly T[]>,
  name: string,
): Promise<T> {
  const found = findByName(value, name)
  if (found !== null) {
    await warn(context, problemsOf(context, kind, problems, name))
    return found
  }
  // One of them can be the reason why the item is not there.
  await warn(context, problems)
  const command = `postuisql ${kind.noun}s list`
  if (value.length === 0) {
    throw usageError(
      `There is no usable ${kind.noun} "${name}", nor any other. They are the ${kind.extension} files of .postuisql/${kind.folder}, in the repository or in your home directory.`,
    )
  }
  const match = closest(
    name,
    value.map((item) => item.name),
  )
  const hint = match === undefined ? "" : ` Did you mean "${match}"?`
  throw usageError(
    `There is no usable ${kind.noun} "${name}".${hint} Run ${command} to see the names.`,
  )
}

/** The problems of the files that a name can stand for, in both scopes. */
export function problemsOf(
  { services }: CommandContext,
  kind: FileKind,
  problems: readonly ConfigProblem[],
  name: string,
): readonly ConfigProblem[] {
  const { directories } = services.config
  const files = [
    pathOfItem(directories, kind, "repo", name),
    pathOfItem(directories, kind, "user", name),
  ]
  return problems.filter((problem) => files.includes(problem.file))
}

/** Tells on stderr what is wrong in files. */
export async function warn(
  context: CommandContext,
  problems: readonly ConfigProblem[],
): Promise<void> {
  for (const problem of problems) {
    await context.note(`warning: ${problem.message}`)
  }
}

/** The SQL of a snippet, without the mark that some Windows editors write first: servers refuse it. */
export function sqlOf({ text }: Snippet): string {
  return text.startsWith("\uFEFF") ? text.slice(1) : text
}

/** The values that a snippet gives to its parameters. */
export function defaultsOf({ params }: Snippet): ParameterDefault[] {
  return params.map((param) => ({ name: param.name, value: param.defaultValue }))
}
