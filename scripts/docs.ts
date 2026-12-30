// Writes the documentation that is generated from the registries: node scripts/docs.ts
//
// test/docs.test.ts fails when a file no longer has the content it would get here.
import { writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { keysDocument, registeredActions } from "./keys-doc.ts"

/** Every generated file, by its path from the root of the repository. */
export const documents: readonly { path: string; content: () => string }[] = [
  { path: "docs/keys.md", content: () => keysDocument(registeredActions()) },
]

if (import.meta.main) {
  for (const { path, content } of documents) {
    writeFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), content())
    console.log(`Wrote ${path}`)
  }
}
