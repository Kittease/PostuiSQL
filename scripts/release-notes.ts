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
 * The tickets that prepare other engines, or the tests, and change nothing that a user can see.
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
  "TSQL-177",
  "TSQL-178",
  "TSQL-179",
  "TSQL-200",
  "TSQL-215",
  "TSQL-218",
  "TSQL-227",
  "TSQL-230",
])

/**
 * The tickets whose commits are only in the notes when `wordings` tells them to users. Each group
 * built one feature step by step, and some steps replace or fix others that no release ever had.
 */
const toldAsAWhole = new Set([
  // SQLite files, in v0.2.0.
  "TSQL-180",
  "TSQL-181",
  "TSQL-182",
  "TSQL-183",
  "TSQL-184",
  "TSQL-185",
  "TSQL-186",
  "TSQL-187",
  "TSQL-188",
  "TSQL-189",
  "TSQL-221",
  "TSQL-224",
  // MySQL and MariaDB, in v0.3.0, and the size of the executable with them.
  "TSQL-190",
  "TSQL-191",
  "TSQL-192",
  "TSQL-193",
  "TSQL-194",
  "TSQL-195",
  "TSQL-196",
  "TSQL-197",
  "TSQL-198",
  "TSQL-199",
  "TSQL-220",
  "TSQL-222",
  "TSQL-223",
  "TSQL-225",
  // The free layout, in v0.1.4.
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
 * subject: one entry, or several for a commit that changes several things. In a section, these come
 * first, in this order.
 */
const wordings = new Map<string, string | readonly string[]>([
  [
    "never run a program of the current folder on Windows",
    "**on Windows, update before you open a repository that you do not trust**: `Ctrl+e` could run a program of the folder where PostuiSQL was started, such as a `notepad.exe` or a `code.cmd` that the repository contains, in place of your editor. PostuiSQL now only runs the one of your `PATH`. Every version up to 0.3.0 has this problem. macOS and Linux do not",
  ],
  [
    "open MySQL and MariaDB servers",
    [
      '**open MySQL and MariaDB servers**: `postuisql mysql://ada@localhost/shop`, or `postuisql mariadb://ada@localhost/shop`. To keep one as a profile, press `N` in the Profiles panel, or write `engine = "mysql"` or `engine = "mariadb"` in `profiles.toml`. With such a URL in `DATABASE_URL`, in the environment or in a `.env` file, `postuisql` alone offers the server in the Profiles panel',
      "do there what you do with PostgreSQL: browse, filter, follow relations, write SQL, edit and review the changes before they are written, draw charts, save snippets and reports, export and import. It was run on MySQL 8.4 and 9, and on MariaDB 10.11 and 11. Older versions are accepted from MySQL 5.7 and MariaDB 10.2, but were not tried. [MySQL and MariaDB](https://github.com/Kittease/PostuiSQL/blob/v0.3.0/README.md#mysql-and-mariadb) says how to start, and [Known limits](https://github.com/Kittease/PostuiSQL/blob/v0.3.0/README.md#known-limits) has what is different",
      "**Before you rely on a read-only profile of these servers**: it refuses what you type to write in your tables, but PostuiSQL cannot read what is inside a procedure or a function. When the account has the right to, one that you call can still change the settings of the server, write a file on its disk, or stop it. On a MariaDB server that records its statements in `performance_schema`, which is not the default, one written for that can even write in your tables. Use an account that can only read: see [Read-only profiles](https://github.com/Kittease/PostuiSQL/blob/v0.3.0/docs/files.md#read-only-profiles)",
      "**Before you log in to MySQL**: some logins need the password itself, such as the first one of an account after the server has started. PostuiSQL only sends it when the certificate of the server proves which server it is, or when you write `allow_cleartext_password = true` in the profile. Otherwise it does not connect, and [says what to do](https://github.com/Kittease/PostuiSQL/blob/v0.3.0/docs/faq.md#mysql-asks-for-the-password-itself-what-does-it-mean)",
      "**Before you change a table without transactions**, such as one of MyISAM or Aria: what was written before a failure stays, when you apply your changes and with `:import`. PostuiSQL says so before it writes, and then says what stayed. With GTIDs, which MySQL turns on by default since 9.7, the server refuses to change such a table and one of InnoDB together: apply their changes apart. See [which tables cannot undo a change](https://github.com/Kittease/PostuiSQL/blob/v0.3.0/docs/faq.md#which-mysql-and-mariadb-tables-cannot-undo-a-change)",
      "**What changes from v0.2.0 with PostgreSQL and SQLite**: `N` in the Profiles panel now asks for MariaDB, MySQL or SQLite first. It opened the form of a SQLite file at once",
      "without a profile or a URL, `postuisql` now offers the server of a `DATABASE_URL` that starts with `mysql://` or `mariadb://`. It ignored such a URL before. As for the others, nothing connects before you press Enter",
      "MySQL and MariaDB are inside for everyone, so the download is larger: 9.6 MB in place of 8.7 MB on macOS arm64, 10.2 MB in place of 9.2 MB on macOS x64, 10.6 MB in place of 9.6 MB on Linux x64, 9.8 MB in place of 8.9 MB on Linux arm64, and 9.0 MB in place of 8.2 MB on Windows. PostuiSQL also takes about 0.3 MB more memory, 8.4 MB in place of 8.0 MB when it is connected and waits. Everything else works with PostgreSQL and with SQLite files as it did",
    ],
  ],
  [
    "destroy the TLS socket before the one below it",
    "on a system without an executable, such as Alpine, where the npm package runs on Node: giving up a connection just as its encryption starts could end PostuiSQL, with PostgreSQL as with the other servers. The executables did not have this problem",
  ],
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
  [
    "open a file from the command line or DATABASE_URL",
    "**open SQLite files**, without a server or a password: `postuisql notes.db`, or `postuisql sqlite:notes.db`. With `DATABASE_URL=sqlite:notes.db` in the environment or in a `.env` file, `postuisql` alone offers the file in the Profiles panel",
  ],
  [
    "fill in a profile of a file in the form",
    'keep a SQLite file as a profile: press `N` in the Profiles panel, or write `engine = "sqlite"` and the `path` of the file in `profiles.toml`. The command line then takes its name, as in `postuisql schema list notes`',
  ],
  [
    "tell of SQLite files in the help and the agent guide",
    "do with a SQLite file what you do with PostgreSQL: browse, filter, follow relations, write SQL, edit and review the changes before they are written, draw charts, save snippets and reports, export, import, and protect it with a read-only profile. [SQLite files](https://github.com/Kittease/PostuiSQL/blob/v0.2.0/README.md#sqlite-files) says how to start. A few things are different: `:explain` shows the steps without their cost, `:explain analyze` and `:db` are refused, and PostuiSQL never creates a file. [Known limits](https://github.com/Kittease/PostuiSQL/blob/v0.2.0/README.md#known-limits) has the whole list",
  ],
  [
    "print the engine of a profile",
    "**What changes from v0.1.4 with PostgreSQL**: `postuisql profiles list` and `postuisql profiles show` print one more key, `engine`, after all the others. A script that reads the keys by name works as before. One that counts the columns, or takes the last one, needs a change",
  ],
  [
    "show the digits that matter of a small cost",
    "a cost below 1 keeps its decimals in the Explain tab: one of 0.28 was shown as `0` in the tree, and one of 0.50 as `1`",
  ],
  [
    "add SQLite to the app",
    "SQLite is inside for everyone, so the download is larger: 8.7 MB in place of 7.1 MB on macOS arm64, 9.2 MB in place of 7.5 MB on macOS x64, 9.6 MB in place of 7.7 MB on Linux x64, 8.9 MB in place of 7.1 MB on Linux arm64, and 8.2 MB in place of 6.6 MB on Windows. `N` in the Profiles panel, which goes to the previous match of a search, now creates a SQLite profile when there is no search. If your `[keys]` give `N` to another action of this panel, move `profiles.new-other` to another key too. Everything else works with PostgreSQL as it did",
  ],
])

/** Whether a commit only changes the pictures and the videos of the README, or their tools. */
function isMedia({ files }: Commit): boolean {
  return files.length > 0 && files.every((file) => file.startsWith("media/"))
}

/**
 * Finds the section of a commit, and the entries to write there. An unknown form is kept whole. A
 * feature or a fix of a test or of a tool goes with the maintenance: nobody would find it in the
 * program. So does every commit of an internal ticket. Null for a commit that the notes leave out.
 */
function classify({
  subject,
  files,
}: Commit): { section: string; entries: readonly string[] } | null {
  // An optional gitmoji, the type, an optional scope, and ! for a breaking change.
  const match = /^(?:[^\w\s]+ )?(\w+)(?:\(([^)]*)\))?(!?): (.+)$/u.exec(subject)
  const [, type = "", ticket = "", mark = "", title = ""] = match ?? []
  const wording = wordings.get(title)
  const entries = typeof wording === "object" ? wording : [wording ?? escapeMarkdown(title)]
  const section = sections.get(type)
  if (section === undefined) {
    return { section: other, entries: [escapeMarkdown(subject)] }
  }
  if (mark === "!") {
    return { section: breaking, entries }
  }
  if (internalTickets.has(ticket)) {
    return { section: maintenance, entries }
  }
  if (toldAsAWhole.has(ticket) && wording === undefined) {
    return null
  }
  const forUsers = files.length === 0 || files.some(isProgram)
  return { section: /^(feat|fix|perf)$/.test(type) && !forUsers ? maintenance : section, entries }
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
      lines.push(...place.entries.map((entry) => `- ${entry} (${commit.hash})`))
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
