// Writes the documentation that is generated from the registries: node scripts/docs.ts [--check]
//
// With --check, writes nothing and fails when a file no longer has the content it would get. The
// release does it, and no test: every ticket that adds an action would otherwise change these files,
// and conflict with the others.
import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { keysDocument, registeredActions } from "./keys-doc.ts"

/** A generated file, by its path from the root of the repository. */
export interface GeneratedDocument {
  readonly path: string
  readonly content: () => string
}

const documents: readonly GeneratedDocument[] = [
  { path: "docs/keys.md", content: () => keysDocument(registeredActions()) },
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
  if (process.argv.includes("--check")) {
    const old = outdated(documents, (path) => readFileSync(fileOf(path), "utf8"))
    if (old.length > 0) {
      console.error(`Out of date: ${old.join(", ")}. Run npm run docs and commit the result.`)
      process.exitCode = 1
    }
  } else {
    for (const { path, content } of documents) {
      writeFileSync(fileOf(path), content())
      console.log(`Wrote ${path}`)
    }
  }
}
