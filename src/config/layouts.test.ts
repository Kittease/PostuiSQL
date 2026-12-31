// The names of `[layout]` in `config.toml`.
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, test } from "node:test"
import { type Settings, writePanelLayout } from "../core/index.ts"
import { loadSettings } from "./settings.ts"

let root = ""

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "postuisql-"))
  mkdirSync(join(root, "user"))
  mkdirSync(join(root, "repository"))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const fileOf = (scope: "user" | "repository") => join(root, scope, "config.toml")

function load(user: string, repository = "") {
  writeFileSync(fileOf("user"), user)
  writeFileSync(fileOf("repository"), repository)
  return loadSettings({ user: join(root, "user"), repo: join(root, "repository") })
}

const linesOf = ({ layout }: Settings) =>
  layout.map((one) => `${one.name} = ${writePanelLayout(one.layout)}`)

test("each key is a name, and its value a line", () => {
  const { value, problems } = load(`
[layout]
default = "(1/2/3/4):40 | 5/6"
focus = "5 | 6"
"review_2-b" = ' 2 / 5 | ( 6 ) '
constructor = "6"
`)
  assert.deepEqual(problems, [])
  assert.deepEqual(linesOf(value), [
    "default = (1/2/3/4):40 | 5/6",
    "focus = 5 | 6",
    "review_2-b = 2/5 | 6",
    "constructor = 6",
  ])
})

test("a repository adds names, and wins over the user for the same one, in its place", () => {
  const { value, problems } = load(
    '[layout]\nfocus = "5 | 6"\nreview = "2/5 | 6"\n',
    '[layout]\nwide = "6/5"\nfocus = "6 | 5"\n',
  )
  assert.deepEqual(problems, [])
  assert.deepEqual(linesOf(value), ["focus = 6 | 5", "review = 2/5 | 6", "wide = 6/5"])
})

test("a mistake names the file, the line and the key, and the other layouts are read", () => {
  const text = `# Layouts
[ui]
mouse = false

[layout]
focus = "5 | 6"
twice = "5 | 6/5"
size = "5:0 | 6"
number = 5
list = ["5", "6"]
inside.name = "5"
reset = "5"
"my layout" = "5"
2nd = "5"
wide = "6/5"
`
  const { value, problems } = load(text)
  assert.deepEqual(linesOf(value), ["focus = 5 | 6", "wide = 6/5"])
  assert.equal(value.ui.mouse, false)
  const file = fileOf("user")
  const name =
    "is not a name for a layout. Start with a letter, then use letters, digits, - and _ only."
  const quotes = 'must be a layout in quotes, such as "5 | 6".'
  const expected = [
    [7, "layout.twice", ": Panel 5 is written twice, at characters 1 and 7. Keep only one."],
    [
      8,
      "layout.size",
      ": The size at character 3 must be from 1 to 9999 columns or rows, or from 1% to 100%.",
    ],
    [9, "layout.number", ` ${quotes}`],
    [10, "layout.list", ` ${quotes}`],
    [11, "layout.inside", ` ${quotes}`],
    [12, "layout.reset", " cannot be a name, because :layout reset forgets what you changed."],
    [13, 'layout."my layout"', ` ${name}`],
    [14, "layout.2nd", ` ${name}`],
  ] as const
  assert.deepEqual(
    // JavaScript gives names such as 2 before the others: the order does not matter here.
    problems.toSorted((one, other) => (one.line ?? 0) - (other.line ?? 0)),
    expected.map(([line, key, reason]) => ({
      file,
      line,
      key,
      message: `${file}:${line}: ${key}${reason} It is ignored.`,
    })),
  )
})

test("a line that is wrong in a repository leaves that of the user", () => {
  const { value, problems } = load(
    '[layout]\ndefault = "5 | 6"\n',
    '\uFEFF[layout]\r\ndefault = "5 | 7"\r\n',
  )
  assert.deepEqual(linesOf(value), ["default = 5 | 6"])
  assert.deepEqual(
    problems.map(({ message }) => message),
    [
      `${fileOf("repository")}:2: layout.default: There is no panel 7, at character 5. The panels are 1 to 6. It is ignored.`,
    ],
  )
})

test("layouts can be written in the other forms of TOML", () => {
  for (const text of [
    'layout.focus = "5 | 6"',
    'layout = { focus = "5 | 6" }',
    "[layout]\nfocus = '''5 | 6'''",
  ]) {
    assert.deepEqual(linesOf(load(text).value), ["focus = 5 | 6"], text)
  }
  const { problems } = load('\n\nlayout = { focus = "5 | 7" }\n')
  assert.deepEqual([problems[0]?.line, problems[0]?.key], [3, "layout.focus"])
})
