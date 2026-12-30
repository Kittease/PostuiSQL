// Writes the documentation that is generated from the code: node scripts/docs.ts [--check] [path]...
//
// Without a path, it is about every document. With --check, writes nothing and fails when a file no
// longer has the content it would get. The release does it for all of them. No test does it for
// docs/keys.md: every ticket that adds an action would otherwise change it, and conflict with the
// others. Settings change rarely, so a test does it for docs/config.md.
import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { configDocument } from "./config-doc.ts"
import { keysDocument, registeredActions } from "./keys-doc.ts"

/** A generated file, by its path from the root of the repository. */
export interface GeneratedDocument {
  readonly path: string
  readonly content: () => string
}

/** Every generated document. */
export const documents: readonly GeneratedDocument[] = [
  { path: "docs/keys.md", content: () => keysDocument(registeredActions()) },
  { path: "docs/config.md", content: configDocument },
]

/** The paths of the documents whose saved text is not the one they would get now. */
export function outdated(
  documents: readonly GeneratedDocument[],
  read: (path: string) => string,
): string[] {
  return documents.filter(({ path, content }) => read(path) !== content()).map(({ path }) => path)
}

if (import.meta.main) {
  const fileOf = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url))
  const paths = process.argv.slice(2).filter((argument) => argument !== "--check")
  const unknown = paths.filter((path) => !documents.some((document) => document.path === path))
  const chosen = documents.filter(({ path }) => paths.length === 0 || paths.includes(path))
  if (unknown.length > 0) {
    const known = documents.map(({ path }) => path).join(", ")
    console.error(`Not a generated document: ${unknown.join(", ")}. They are ${known}.`)
    process.exitCode = 2
  } else if (process.argv.includes("--check")) {
    const old = outdated(chosen, (path) => readFileSync(fileOf(path), "utf8"))
    if (old.length > 0) {
      console.error(`Out of date: ${old.join(", ")}. Run npm run docs and commit the result.`)
      process.exitCode = 1
    }
  } else {
    for (const { path, content } of chosen) {
      writeFileSync(fileOf(path), content())
      console.log(`Wrote ${path}`)
    }
  }
}
