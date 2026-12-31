// What a release tag means, and the notes of its release, written from the commits since the last one.
import { spawnSync } from "node:child_process"

/** What the tag of a release says about it. */
export interface Release {
  readonly tag: string
  /** The tag without its `v`. */
  readonly version: string
  /** True for a version with a suffix, such as `0.1.0-rc.1`. */
  readonly prerelease: boolean
}

/** A commit, with its short hash, the first line of its message and the files it changes. */
export interface Commit {
  readonly hash: string
  readonly subject: string
  /** Paths from the root of the repository. */
  readonly files: readonly string[]
}

const number = "(?:0|[1-9]\\d*)"
const identifier = `(?:${number}|\\d*[A-Za-z-][0-9A-Za-z-]*)`
const tagPattern = new RegExp(
  `^v(${number}\\.${number}\\.${number}(-${identifier}(?:\\.${identifier})*)?)$`,
)

/** Reads a release tag. Throws when it is not `v` and a semantic version without build metadata. */
export function parseTag(tag: string): Release {
  const [, version, suffix] = tagPattern.exec(tag) ?? []
  if (version === undefined) {
    throw new Error(`${tag} is not a release tag. Name it like v1.2.3 or v1.2.3-rc.1.`)
  }
  return { tag, version, prerelease: suffix !== undefined }
}

/** Runs git and returns what it prints, or null when it fails and that is an answer. */
function git(directory: string, args: string[], canFail: boolean): string | null {
  const { status, stdout, stderr, error } = spawnSync("git", args, {
    cwd: directory,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
  if (error) {
    throw new Error(`Could not start git: ${error.message}.`)
  }
  if (status === 0) {
    return stdout.trimEnd()
  }
  if (canFail) {
    return null
  }
  throw new Error(`git ${args.join(" ")} failed: ${stderr.trim()}`)
}

/**
 * The tag that the notes of a release start from, or null for the first release. A final version
 * starts from the last final one, so that its notes include what its pre-releases announced.
 */
export function previousTag(release: Release, directory: string): string | null {
  const args = ["describe", "--tags", "--abbrev=0", "--match", "v[0-9]*"]
  if (!release.prerelease) {
    args.push("--exclude", "*-*")
  }
  // Fails when no tag is found, and when the release is the very first commit.
  return git(directory, [...args, `refs/tags/${release.tag}^`], true)
}

/** The commits of a release that its previous tag does not have, oldest first, without merges. */
export function commitsOf(release: Release, previous: string | null, directory: string): Commit[] {
  if (git(directory, ["rev-parse", "--is-shallow-repository"], false) === "true") {
    throw new Error("The history is incomplete. Run git fetch --unshallow --tags and try again.")
  }
  const end = `refs/tags/${release.tag}`
  const range = previous === null ? end : `refs/tags/${previous}..${end}`
  // Each commit starts with a character that no message has, and its files follow, one on each line.
  const format = ["--no-merges", "--no-renames", "--name-only", "--format=%x01%h %s"]
  const log = git(
    directory,
    ["-c", "core.quotePath=false", "log", "--reverse", ...format, range, "--"],
    false,
  )
  return (log ?? "")
    .split("\u0001")
    .slice(1)
    .map((entry) => {
      const [title = "", ...files] = entry.split("\n").filter((line) => line !== "")
      const space = title.indexOf(" ")
      return { hash: title.slice(0, space), subject: title.slice(space + 1), files }
    })
}

const breaking = "Breaking changes"
const other = "Other changes"
const maintenance = "Maintenance"

/** The section of each type of commit, in the order of the notes. */
const sections = new Map([
  ["feat", "Features"],
  ["fix", "Bug fixes"],
  ["perf", "Performance"],
  ["docs", "Documentation"],
  ["refactor", "Refactoring"],
  ["test", "Tests"],
  ["build", "Build"],
  ["ci", "Continuous integration"],
  ["chore", maintenance],
])

/**
 * Whether a file is a part of what people install. Its tests are not, nor is `package.json`: it also
 * has the commands of the developers, and a new dependency changes the lock file too.
 */
function isProgram(file: string): boolean {
  return (
    /^(src|npm)\/|^install\.(sh|ps1)$|^package-lock\.json$/.test(file) && !file.endsWith(".test.ts")
  )
}

/**
 * The tickets that prepare other engines, with their guard, and change nothing that a user can see.
 * Their commits go with the maintenance, even when they change the program.
 */
const internalTickets = new Set([
  "TSQL-147",
  "TSQL-148",
  "TSQL-166",
  "TSQL-167",
  "TSQL-168",
  "TSQL-169",
  "TSQL-170",
  "TSQL-171",
  "TSQL-172",
  "TSQL-173",
  "TSQL-174",
  "TSQL-175",
  "TSQL-176",
  "TSQL-200",
  "TSQL-215",
  "TSQL-218",
])

/**
 * The tickets that built the free layout of v0.1.4 step by step. Some steps replace or fix others that
 * no release ever had, so the notes only have the commits that `wordings` tells to users.
 */
const layoutTickets = new Set([
  "TSQL-202",
  "TSQL-203",
  "TSQL-205",
  "TSQL-206",
  "TSQL-207",
  "TSQL-208",
  "TSQL-209",
  "TSQL-210",
  "TSQL-211",
  "TSQL-212",
  "TSQL-213",
  "TSQL-214",
  "TSQL-216",
])

/**
 * What the notes say instead of a subject written for developers, in Markdown, by the text of the
 * subject. In a section, these come first, in this order.
 */
const wordings = new Map([
  [
    "read paths with accents right in the Windows executable",
    "on Windows, save your profiles and queries when a folder has an accent or a non-English letter in its name, such as C:\\\\Users\\\\José: versions 0.1.0 to 0.1.2 could save nothing there",
  ],
  [
    "read and write a layout as a line",
    "put each panel where you want it, with one line: `:layout 5 | 6` has the query on the left and its results on the right, `:layout 2/5 | 6` adds the schema above the query, and `:layout reset` goes back. The numbers are those in the borders of the panels. [Layout](https://github.com/Kittease/PostuiSQL/blob/v0.1.4/docs/layout.md) explains it with drawings",
  ],
  [
    "move any panel with Ctrl+w H J K L, x, r and R",
    "move the panel you are in with keys: `Ctrl+w H`, `J`, `K` and `L` put it at the far left, at the bottom, at the top and at the far right, or next to another panel with its number, such as `Ctrl+w 2 L` for the right of panel 2. `Ctrl+w x` exchanges it with the next one, and `Ctrl+w r` and `Ctrl+w R` rotate its row or column",
  ],
  [
    "hide any panel and show it again where it was",
    "hide the panel you are in with `Ctrl+w c`, and panels 1 to 4 together with `Ctrl+w s`. `g1` to `g6` show a panel again, where it was",
  ],
  [
    "name layouts in the settings and go from one to another",
    "give names to your layouts in the new `[layout]` section of `config.toml`, for you or for your team. `Ctrl+w Space` goes from one to the next. PostuiSQL remembers the layout you have when you quit",
  ],
  [
    "keep the tree of the layout and resize any border",
    "resize panels 1 to 4 in height too. **What changes from v0.1.3**: in these panels, `Ctrl+w +` and `Ctrl+w -` changed the width, and now change the height when the terminal is high enough. `Ctrl+w >` and `Ctrl+w <` still change the width. If your `[keys]` give one of the new keys above to another action, such as `Ctrl+w s`, that line is ignored and a message says so: choose other keys for one of the two. Everything else in your files works as before",
  ],
  [
    "take a count typed inside a key sequence",
    "a number typed after `Ctrl+w` counts, as in vim: `Ctrl+w 10 >` makes the panel 10 columns wider, as `10 Ctrl+w >` does. It did nothing before",
  ],
  [
    "keep the sizes on ctrl+w = while a panel is zoomed",
    "`Ctrl+w =` in a zoomed panel no longer resets the sizes of the panels without saying so: like the other keys that resize, it changes nothing and says to leave the zoom first",
  ],
])

/** Whether a commit only changes the pictures and the videos of the README, or their tools. */
function isMedia({ files }: Commit): boolean {
  return files.length > 0 && files.every((file) => file.startsWith("media/"))
}

/**
 * Finds the section of a commit, and what to write there. An unknown form is kept whole. A feature
 * or a fix of a test or of a tool goes with the maintenance: nobody would find it in the program. So
 * does every commit of an internal ticket. Null for a commit that the notes leave out.
 */
function classify({ subject, files }: Commit): { section: string; text: string } | null {
  // An optional gitmoji, the type, an optional scope, and ! for a breaking change.
  const match = /^(?:[^\w\s]+ )?(\w+)(?:\(([^)]*)\))?(!?): (.+)$/u.exec(subject)
  const [, type = "", ticket = "", mark = "", title = ""] = match ?? []
  const wording = wordings.get(title)
  const text = wording ?? escapeMarkdown(title)
  const section = sections.get(type)
  if (section === undefined) {
    return { section: other, text: escapeMarkdown(subject) }
  }
  if (mark === "!") {
    return { section: breaking, text }
  }
  if (internalTickets.has(ticket)) {
    return { section: maintenance, text }
  }
  if (layoutTickets.has(ticket) && wording === undefined) {
    return null
  }
  const forUsers = files.length === 0 || files.some(isProgram)
  return { section: /^(feat|fix|perf)$/.test(type) && !forUsers ? maintenance : section, text }
}

/** Makes Markdown show a text as it is written. */
function escapeMarkdown(text: string): string {
  return text.replace(/[\\`*_[\]<~]/g, "\\$&")
}

/** The place of a commit in its section: that of its wording, or else after all of them. */
function rankOf({ subject }: Commit): number {
  const rank = [...wordings.keys()].findIndex((title) => subject.endsWith(`: ${title}`))
  return rank === -1 ? wordings.size : rank
}

/** The longest text that GitHub takes for a release. */
const maximumLength = 125_000

/**
 * Writes the notes of a release in Markdown, with the commits grouped by type, without those that
 * only change `media/` or are a step of a feature told as a whole. `changelog` is the address of the
 * full list of commits. Notes too long for GitHub are cut at the end of a line.
 */
export function releaseNotes(commits: readonly Commit[], changelog: string): string {
  const groups = new Map<string, string[]>()
  const told = commits.filter((one) => !isMedia(one))
  for (const commit of told.sort((a, b) => rankOf(a) - rankOf(b))) {
    const place = classify(commit)
    if (place !== null) {
      const lines = groups.get(place.section) ?? []
      lines.push(`- ${place.text} (${commit.hash})`)
      groups.set(place.section, lines)
    }
  }
  const list = [breaking, ...sections.values(), other]
    .filter((section) => groups.has(section))
    .map((section) => `## ${section}\n\n${(groups.get(section) ?? []).join("\n")}\n\n`)
    .join("")
  const link = `Full list of commits: ${changelog}\n`
  if (list.length + link.length <= maximumLength) {
    return list + link
  }
  const notice = "\n\nThe list is too long to be shown in full.\n\n"
  const end = list.lastIndexOf("\n", maximumLength - notice.length - link.length)
  return list.slice(0, end) + notice + link
}
