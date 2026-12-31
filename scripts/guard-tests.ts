// Refuses a change to what PostgreSQL users have since v0.1.0: npm run guard:tests [-- <option>]
//
//   --approve <reason> [<text>...]   adds the changes that are left to the approved ones, with this
//                                    reason: all of them, or those whose name has one of the texts
//
// It compares the tests, their snapshots, and the keys, commands and messages of docs/keys.md and
// docs/cli.md with those of the tag. Adding is free. What changed or is gone must be in
// test/guard/approved.json with a reason, and an approval is only for the text it was given for. It
// ends with status 1 when a change is not approved. scripts/guard-units.ts tells how it compares.
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"
import { documents } from "./docs.ts"
import {
  type Approval,
  compareTrees,
  judge,
  readApprovals,
  TestReader,
  type Tree,
} from "./guard-units.ts"
import { extractTag } from "./tag.ts"

/** The version whose users must not lose anything. */
export const base = "v0.1.0"

/** The files of `src`, `test` and `docs` in a directory. */
export function treeOf(directory: string): Tree {
  const paths = ["docs", "src", "test"].flatMap((top) =>
    readdirSync(join(directory, top), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name).slice(directory.length + 1)),
  )
  return {
    paths: paths.map((path) => path.replaceAll("\\", "/")).sort(),
    read: (path) => readFileSync(join(directory, path), "utf8"),
  }
}

/** This checkout, with the documents it would generate: tickets do not commit those. */
async function currentTree(root: string): Promise<Tree> {
  const generated = new Map<string, string>()
  for (const { path, content } of documents) {
    generated.set(path, await content())
  }
  const { paths, read } = treeOf(root)
  return { paths, read: (path) => generated.get(path) ?? read(path) }
}

/** Writes the approvals, sorted so that two branches rarely add at the same place. */
function write(file: string, approvals: readonly Approval[]): void {
  const approved = approvals
    .map(({ name, now, reason }) => ({ name, now, reason }))
    .sort((one, other) => (one.name < other.name ? -1 : one.name > other.name ? 1 : 0))
  writeFileSync(file, `${JSON.stringify({ approved }, null, 2)}\n`)
}

async function main(): Promise<number> {
  const { values: options, positionals: texts } = parseArgs({
    options: { approve: { type: "string" } },
    allowPositionals: true,
  })
  const root = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "")
  const file = join(root, "test", "guard", "approved.json")
  const approvals = readApprovals(readFileSync(file, "utf8"))
  const directory = mkdtempSync(join(tmpdir(), "postuisql-guard-"))
  const reader = new TestReader()
  try {
    const old = join(directory, "tree")
    extractTag(base, old, ["docs", "src", "test"])
    const findings = compareTrees(treeOf(old), await currentTree(root), reader)
    const { refused, unused } = judge(findings, approvals)
    if (options.approve !== undefined) {
      const reason = options.approve.trim()
      if (reason === "") {
        throw new Error("Say why the changes are right: --approve <reason>")
      }
      const chosen = refused.filter(
        ({ name }) => texts.length === 0 || texts.some((text) => name.includes(text)),
      )
      const kept = approvals.filter((approval) => !unused.includes(approval))
      write(file, [...kept, ...chosen.map(({ name, now }) => ({ name, now, reason }))])
      for (const { name } of chosen) {
        console.log(`Approved: ${name}`)
      }
      return 0
    }
    for (const { name } of unused) {
      console.log(`No longer needed in test/guard/approved.json: ${name}`)
    }
    if (refused.length === 0) {
      console.log(`Nothing is lost since ${base}. ${findings.length} changes are approved.`)
      return 0
    }
    for (const { name, now } of refused) {
      console.error(`${now === "removed" ? "Removed" : "Changed"}: ${name}`)
    }
    console.error(
      `\n${refused.length} changes to what PostgreSQL users have since ${base}. Undo them. If they are right for these users, run: npm run guard:tests -- --approve "<reason>" ["<part of a name>"]`,
    )
    return 1
  } finally {
    reader.close()
    rmSync(directory, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  process.exitCode = await main()
}
