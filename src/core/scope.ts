/** Where a file is kept: `.postuisql/` in the repository, or the one in the home directory. */
export type Scope = "repo" | "user"

/** Names something that is saved in a scope. */
export interface ScopedRef {
  readonly scope: Scope
  readonly name: string
}

/** Finds an item by name. When both scopes have it, the one of the repository wins. */
export function findByName<T extends ScopedRef>(items: readonly T[], name: string): T | null {
  const named = items.filter((item) => item.name === name)
  return named.find((item) => item.scope === "repo") ?? named[0] ?? null
}
