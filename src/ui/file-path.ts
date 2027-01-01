// What a database that is a file is called, where its whole path is too long.
import { basename, dirname, extname, join } from "node:path"
import { profileNameRule } from "../core/index.ts"

/** The name of a file with its folder, as in `data/notes.db`. */
export function shortPath(path: string): string {
  return join(basename(dirname(path)), basename(path))
}

/** A name for the profile of a file, without its extension. Empty when it cannot be one. */
export function nameForFile(path: string): string {
  const name = basename(path, extname(path))
  return profileNameRule(name) === null ? name : ""
}
