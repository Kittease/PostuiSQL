import { resolve } from "node:path"

/**
 * The path of a file the user named. A relative path starts from the working directory, as in a
 * shell, and quotes around it are dropped. The file service replaces a `~` at its start.
 */
export function pathOf(typed: string): string {
  const path = typed.trim().replace(/^(["'])(.*)\1$/, "$2")
  return /^~(?:[/\\]|$)/.test(path) ? path : resolve(path)
}
