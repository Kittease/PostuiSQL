// Checks a release tag and writes the notes of its release: node scripts/release.ts <tag>
//
// The tag must exist. The notes go to dist/release-notes.md. In GitHub Actions, the version and
// whether it is a pre-release are also outputs of the step.
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { commitsOf, parseTag, previousTag, releaseNotes } from "./release-notes.ts"

const file = join("dist", "release-notes.md")

function run(tag: string): void {
  const release = parseTag(tag)
  const previous = previousTag(release, ".")
  const commits = commitsOf(release, previous, ".")
  const server = process.env.GITHUB_SERVER_URL ?? "https://github.com"
  const repository = `${server}/${process.env.GITHUB_REPOSITORY ?? "Kittease/PostuiSQL"}`
  const changelog =
    previous === null
      ? `${repository}/commits/${tag}`
      : `${repository}/compare/${previous}...${tag}`

  mkdirSync("dist", { recursive: true })
  writeFileSync(file, releaseNotes(commits, changelog))
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `version=${release.version}\nprerelease=${release.prerelease}\n`,
    )
  }
  const kind = release.prerelease ? "pre-release" : "release"
  console.log(
    `${file}: ${kind} ${release.version}, ${commits.length} commits since ${previous ?? "the beginning"}`,
  )
}

try {
  const [tag] = process.argv.slice(2)
  if (tag === undefined) {
    throw new Error("Give the tag of the release: node scripts/release.ts v1.2.3")
  }
  run(tag)
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
}
