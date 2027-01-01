// Checks the documents written by hand against the program: the keys and the commands they name
// exist, their example files have no mistake, their links lead somewhere, the README has a complete
// table of contents, its pictures have a text, and each of its features has a video.
import assert from "node:assert/strict"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { describe, test } from "node:test"
import { fileURLToPath } from "node:url"
import { registeredActions } from "../scripts/keys-doc.ts"
import { countDrawings, layoutPage, settingsOf, withDrawings } from "../scripts/layout-doc.ts"
import { mainPackageName } from "../scripts/npm-packages.ts"
import { commands } from "../src/cli/commands/index.ts"
import { parse } from "../src/cli/parse.ts"
import { createConfigService } from "../src/config/testing.ts"
import { createFakeServices } from "../src/core/fakes/index.ts"
import {
  defaultSettings,
  PanelLayoutError,
  parsePanelLayout,
  writePanelLayout,
} from "../src/core/index.ts"
import { createApp } from "../src/ui/app.ts"
import { argumentProblem, parseCommand } from "../src/ui/command-line/registry.ts"
import { layoutGroup } from "../src/ui/help.ts"
import { displayKeys, parseKeys } from "../src/ui/keymap/keys.ts"
import { builtInLayout } from "../src/ui/layout.ts"
import {
  parseChosenName,
  parseHiddenLists,
  parsePanelsFile,
} from "../src/ui/panel-sizes/panel-sizes.ts"

const root = fileURLToPath(new URL("..", import.meta.url))
const written = [
  "README.md",
  "docs/files.md",
  "docs/layout.md",
  "docs/faq.md",
  "docs/terminals.md",
  "docs/CONTRIBUTING.md",
]
const linked = [
  ...written,
  "CLAUDE.md",
  "npm/README.md",
  "docs/spec.md",
  "docs/keys.md",
  "docs/config.md",
  "docs/cli.md",
]

const read = (path: string) => readFileSync(join(root, path), "utf8")

/** The blocks of code of a document. */
function blocksOf(document: string): { language: string; text: string }[] {
  return [...document.matchAll(/^```(\w*)\n(.*?)^```$/gms)].map(([, language = "", text = ""]) => ({
    language,
    text,
  }))
}

/** A document without its blocks of code. */
function proseOf(document: string): string {
  return document.replace(/^```.*?^```$/gms, "")
}

/** The code written between backquotes in the text of a document. */
function codeOf(document: string): string[] {
  return [...proseOf(document).matchAll(/`([^`\n]+)`/g)].map(([, code = ""]) => code)
}

describe("the keys of the documents", () => {
  const actions = registeredActions().map(({ description, bindings }) => ({
    description,
    keys: bindings.map(({ keys }) => displayKeys(parseKeys(keys))),
  }))

  /** The keys written in a text, without their count. */
  function keysIn(text: string): string[] {
    return [...text.matchAll(/<kbd>(.*?)<\/kbd>/g)].map(([, keys = ""]) =>
      keys
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">")
        .replace(/^[1-9]\d*(?=.)/, ""),
    )
  }

  for (const path of written) {
    test(`${path} names keys that exist`, () => {
      for (const keys of keysIn(read(path))) {
        assert.ok(
          actions.some((action) => action.keys.includes(keys)),
          `No action has the keys ${keys}. Write them as the help does.`,
        )
      }
    })
  }

  test("the table of the README says what each key does", () => {
    const rows = [...read("README.md").matchAll(/^\| (<kbd>.*<\/kbd>) \| (.*) \|$/gm)]
    assert.ok(rows.length > 5)
    for (const [, cell = "", description = ""] of rows) {
      for (const keys of keysIn(cell)) {
        assert.ok(
          actions.some(
            (action) => action.description === description && action.keys.includes(keys),
          ),
          `No action with the keys ${keys} is described as "${description}"`,
        )
      }
    }
  })
})

describe("the commands of the documents", () => {
  /** Cuts a line as a shell does, quotes included, up to a comment. */
  function wordsOf(line: string): string[] {
    return [...line.replace(/\s#.*$/, "").matchAll(/"([^"]*)"|(\S+)/g)].map(
      ([, quoted, word]) => quoted ?? word ?? "",
    )
  }

  /** The command lines of a document that call one of these programs, without its name. */
  function callsOf(document: string, program: RegExp): string[] {
    const shell = blocksOf(document).filter(({ language }) => language === "sh")
    const lines = [...shell.flatMap(({ text }) => text.split("\n")), ...codeOf(document)]
    return lines.filter((line) => program.test(line)).map((line) => line.replace(program, ""))
  }

  /** What is wrong with the arguments of `postuisql`, or null. */
  function mistakeIn(line: string): string | null {
    const words = wordsOf(line)
    if (commands.some(({ name }) => name === words.join(" "))) {
      return null // Named in a sentence, without its arguments.
    }
    try {
      const call = parse(words, commands)
      if (call.kind === "ui" && call.target === "notes.db") {
        return null // The SQLite file of the examples.
      }
      // Any word that is not a command is read as a profile.
      return call.kind === "ui" && !/^shop$|:\/\/|^$/.test(call.target ?? "")
        ? `"${call.target}" is not a command`
        : null
    } catch (error) {
      return String(error)
    }
  }

  for (const path of written) {
    test(`${path} calls postuisql as it is`, () => {
      for (const line of callsOf(read(path), /^(npx @postuisql\/cli|postuisql)(?= |$)/)) {
        assert.equal(mistakeIn(line), null, `postuisql${line}`)
      }
      for (const line of callsOf(read(path), /^npm run dev -- /)) {
        assert.equal(mistakeIn(line), null, `postuisql ${line}`)
      }
    })

    test(`${path} names scripts of package.json`, () => {
      const scripts = Object.keys(JSON.parse(read("package.json")).scripts)
      for (const line of callsOf(read(path), /^npm run (?=\S)/)) {
        const name = line.split(" ")[0] ?? ""
        assert.ok(scripts.includes(name), `npm run ${name}`)
      }
    })

    test(`${path} names commands of the interface that exist`, () => {
      const settings = { value: defaultSettings, problems: [] }
      const app = createApp(createFakeServices(), "dark", settings)
      const document = read(path)
      const sql = blocksOf(document).filter(({ language }) => language === "sql")
      const parameters = sql.flatMap(({ text }) => text.match(/(?<!:):[a-z]\w*/g) ?? [])
      for (const code of codeOf(document).filter((one) => /^:[a-z]/.test(one))) {
        const isParameter = code === ":name" || parameters.some((name) => code.startsWith(name))
        if (!isParameter) {
          const { name, argument } = parseCommand(code)
          const command = app.commands.find(name)
          assert.ok(command, `There is no command ${code}`)
          assert.equal(argumentProblem(command, argument), null)
        }
      }
    })
  }

  for (const path of ["README.md", "npm/README.md"]) {
    test(`${path} installs the npm package by its name`, () => {
      const calls = callsOf(read(path), /^(npx|npm install -g) /)
      assert.equal(calls.length, 2)
      for (const line of calls) {
        assert.equal(line.split(" ")[0], mainPackageName)
      }
    })
  }

  test("a mistake is found", () => {
    assert.equal(mistakeIn(" query shop --limit 5"), null)
    assert.match(mistakeIn(" exprot") ?? "", /not a command/)
    assert.match(mistakeIn(" query shop --limits 5") ?? "", /Unknown flag/)
    assert.match(mistakeIn(" snippets run sales/revenue") ?? "", /needs --profile/)
  })
})

describe("the example files of the documents", () => {
  for (const path of ["README.md", "docs/files.md"]) {
    test(`${path} shows files without a mistake`, async (t) => {
      const project = mkdtempSync(join(tmpdir(), "postuisql-"))
      t.after(() => rmSync(project, { recursive: true, force: true }))
      const examples = blocksOf(read(path)).filter(({ language }) => /^(toml|sql)$/.test(language))
      for (const { text } of examples) {
        const name = /^(?:#|--) (\.postuisql\/\S+)\n/.exec(text)?.[1]
        assert.ok(name, `The first line must be the path of the file: ${text}`)
        mkdirSync(dirname(join(project, name)), { recursive: true })
        writeFileSync(join(project, name), text)
      }
      const config = createConfigService({
        user: join(project, "nobody"),
        repo: join(project, ".postuisql"),
      })
      const { profiles, snippets, reports } = config
      const loaded = [await profiles.list(), await snippets.list(), await reports.list()]
      const settings = await config.settings()
      assert.deepEqual(
        [...loaded, settings].flatMap(({ problems }) => problems),
        [],
      )
      const files = new Set(examples.map(({ text }) => text.split("\n")[0]))
      const items = loaded.map(({ value }) => value.length)
      // The profiles are all in one file, and so are the settings.
      const hasSettings = files.has("# .postuisql/config.toml")
      assert.equal((items[0] ?? 0) > 0, true)
      assert.equal((items[1] ?? 0) + (items[2] ?? 0), files.size - (hasSettings ? 2 : 1))
      assert.equal(settings.value.layout.length > 0, hasSettings)
    })
  }
})

describe("the layouts of docs/files.md", () => {
  const section = read("docs/files.md").split("\n## Layouts\n")[1]?.split("\n## ")[0] ?? ""

  test("are lines that PostuiSQL writes in the same way", () => {
    const rows = [...section.matchAll(/^\| `(:layout )?([^a-z`]*\d[^`]*)` \|/gm)]
    const lines = rows.map(([, , line = ""]) => line.replaceAll("\\|", "|"))
    assert.equal(lines.length, 8)
    for (const line of lines) {
      assert.equal(writePanelLayout(parsePanelLayout(line)), line)
    }
  })

  test("the example of state/panels.json is read as it says", () => {
    const text = blocksOf(section).find(({ language }) => language === "json")?.text ?? ""
    const layout = parsePanelsFile(text)
    assert.ok(layout)
    assert.equal(writePanelLayout(layout), "(2/5):70 | 6")
    assert.equal(parseChosenName(text), "review")
    assert.deepEqual(parseHiddenLists(text, layout), [1])
  })
})

describe("docs/layout.md", () => {
  const page = read(layoutPage)
  const mistakes = page.split("\n## Mistakes in a line\n")[1]?.split("\n## ")[0] ?? ""
  const plain = (cell: string) => cell.replaceAll("\\|", "|")
  /** The rows of the table of mistakes: a wrong line, what is said of it, and a right one. */
  const rows = [...mistakes.matchAll(/^\| `(.*?)` \| (.*) \| `(.*?)` \|$/gm)].map(
    ([, wrong = "", message = "", right = ""]) => ({
      wrong: wrong === '""' ? "" : plain(wrong),
      message: plain(message),
      right: plain(right),
    }),
  )

  /** The mistake that the parser finds in a line, or null. */
  function mistakeIn(line: string): string | null {
    try {
      parsePanelLayout(line)
      return null
    } catch (error) {
      assert.ok(error instanceof PanelLayoutError)
      return error.message
    }
  }

  test("has the drawings and the messages of the app", async () => {
    assert.equal(blocksOf(page).filter(({ language }) => language === "text").length > 20, true)
    assert.equal(
      countDrawings(page),
      blocksOf(page).filter(({ language }) => language === "text").length,
      "A drawing needs a comment right before it that says how it is made: see scripts/layout-doc.ts",
    )
    assert.equal(await withDrawings(page), page, "Run: npm run docs -- docs/layout.md")
  })

  test("a drawing that is not what the app draws is found", async () => {
    const old = "<!-- plans 60x16: :layout 5 | 6; g1 -->\n```text\nold\n```\n"
    const made = await withDrawings(old)
    assert.match(made, /^before +g1\n┌─+┬─+┐ /m)
    assert.match(made, /│ 5 +│ 6\* +│ /)
    assert.equal(await withDrawings(made), made)
    await assert.rejects(
      withDrawings("<!-- messages 60x16: g5; g6 -->\n```text\n```\n"),
      /must give one message, not 0/,
    )
  })

  test("has lines that PostuiSQL writes in the same way", () => {
    const code = codeOf(page.replace(mistakes, "")).map(plain)
    const lines = code
      .map((text) => text.replace(/^:layout /, ""))
      .filter((text) => /\d/.test(text) && /^[\d|/():%\s-]+$/.test(text))
    assert.ok(new Set(lines).size > 12)
    for (const line of lines) {
      assert.equal(writePanelLayout(parsePanelLayout(line)), line)
    }
  })

  test("its example of config.toml has no mistake, and the names of the page", () => {
    const { value, problems } = settingsOf(page)
    assert.deepEqual(problems, [])
    const example = blocksOf(page).find(({ language }) => language === "toml")?.text ?? ""
    for (const { name, layout } of value.layout) {
      assert.ok(example.includes(`\n${name} = "${writePanelLayout(layout)}"\n`), name)
    }
    const names = value.layout.map(({ name }) => name)
    assert.deepEqual(names, ["default", "focus", "review"])
    assert.equal(writePanelLayout(builtInLayout), "1/2/3/4 | 5/6")
    assert.deepEqual(value.layout[0]?.layout, builtInLayout)
    // `large` is the example of a name that does not exist.
    const used = codeOf(page).flatMap((text) => /^:layout ([a-z]+)$/.exec(text)?.[1] ?? [])
    assert.deepEqual(
      [...new Set(used)].filter((name) => !names.includes(name)),
      ["reset", "large"],
    )
  })

  test("its example of state/panels.json is read as it says", () => {
    const text = blocksOf(page).find(({ language }) => language === "json")?.text ?? ""
    const layout = parsePanelsFile(text)
    assert.ok(layout)
    assert.ok(text.includes(`"layout": "${writePanelLayout(layout)}"`))
    assert.equal(parseChosenName(text), "review")
    assert.deepEqual(parseHiddenLists(text, layout), [1])
  })

  test("has every message of the parser, each with a right line", () => {
    assert.equal(rows.length, mistakes.match(/^\| `/gm)?.length)
    for (const { wrong, message, right } of rows) {
      assert.equal(mistakeIn(wrong), message, wrong)
      assert.equal(mistakeIn(right), null, right)
      assert.equal(writePanelLayout(parsePanelLayout(right)), right)
    }
    // A message without what changes in it: the numbers, and what the line has.
    const kinds = new Set(rows.map(({ message }) => message.replace(/\d+|^".*?"/g, "…")))
    const source = read("src/core/panel-layout.ts")
    assert.equal(kinds.size, source.match(/new PanelLayoutError\(/g)?.length)
  })

  test("has every key of the group Layout of the help", () => {
    const keys = [...page.matchAll(/<kbd>(.*?)<\/kbd>/g)].map(([, one = ""]) =>
      one.replace("&lt;", "<").replace("&gt;", ">"),
    )
    const actions = registeredActions().filter(({ group }) => group === layoutGroup)
    assert.ok(actions.length > 10)
    for (const { id, bindings } of actions) {
      assert.ok(
        bindings.some((binding) => keys.includes(displayKeys(parseKeys(binding.keys)))),
        `Nothing says what ${id} does`,
      )
    }
  })

  test("writes keys with a number as they are typed", () => {
    const bound = registeredActions().flatMap(({ bindings }) =>
      bindings.map(({ keys }) => displayKeys(parseKeys(keys))),
    )
    const counted = codeOf(page).filter((text) => /^(\d+ )?Ctrl\+w /.test(text))
    assert.ok(counted.length > 2)
    for (const text of counted) {
      const keys = text
        .split(" ")
        .filter((word) => !/^\d+$/.test(word))
        .join(" ")
      // The last line of the screen has a key and what it does.
      assert.ok(bound.includes(keys) || keys === "Ctrl+w s sidebar", text)
    }
  })
})

describe("the links of the documents", () => {
  /** The anchors that GitHub gives to the headings of a document. */
  function anchorsOf(document: string): string[] {
    return [...proseOf(document).matchAll(/^#+ (.*)$/gm)].map(([, heading = ""]) =>
      heading
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s_-]/gu, "")
        .replaceAll(" ", "-"),
    )
  }

  /** Whether a file exists with these capitals: macOS and Windows would accept others. */
  function exists(path: string): boolean {
    try {
      return readdirSync(dirname(path)).includes(basename(path))
    } catch {
      return false
    }
  }

  /** The links of a document that lead nowhere in the repository. */
  function broken(path: string, document: string): string[] {
    const links = [...proseOf(document).matchAll(/\]\(([^)\s]+)\)|\b(?:href|src)="([^"]+)"/g)].map(
      ([, link, attribute]) => link ?? attribute ?? "",
    )
    return links.filter((link) => {
      if (/^[a-z]+:/.test(link)) {
        return false
      }
      const [file = "", anchor] = link.split("#")
      const target = file === "" ? join(root, path) : join(root, dirname(path), file)
      if (!exists(target)) {
        return true
      }
      return anchor !== undefined && !anchorsOf(readFileSync(target, "utf8")).includes(anchor)
    })
  }

  for (const path of linked) {
    test(`those of ${path} resolve`, () => {
      assert.deepEqual(broken(path, read(path)), [])
    })
  }

  test("a link that leads nowhere is found", () => {
    const document = "[a](faq.md) [b](Faq.md) [c](faq.md#nothing) [d](https://example.com) [e](#f)"
    assert.deepEqual(broken("docs/x.md", document), ["Faq.md", "faq.md#nothing", "#f"])
    assert.deepEqual(broken("docs/x.md", '<a href="faq.md"><img src="no.gif"></a>'), ["no.gif"])
  })

  test("the table of contents of the README has every section and every feature", () => {
    const readme = read("README.md")
    const contents = /\n\*\*Contents\*\*\n\n(.*?)\n\n## Install\n/s.exec(readme)?.[1] ?? ""
    const features = readme.split("\n## Features\n")[1]?.split("\n## ")[0] ?? ""
    const expected: string[] = []
    for (const [, title = ""] of proseOf(readme).matchAll(/^## (.*)$/gm)) {
      expected.push(`- [${title}](#${anchorsOf(`## ${title}`)[0]})`)
      if (title === "Features") {
        for (const [, feature = ""] of proseOf(features).matchAll(/^### (.*)$/gm)) {
          expected.push(`  - [${feature}](#${anchorsOf(`### ${feature}`)[0]})`)
        }
      }
    }
    assert.ok(expected.some((line) => line.startsWith("  - ")))
    assert.deepEqual(contents.split("\n"), expected)
  })

  test("the README leads to every document for users", () => {
    const readme = read("README.md")
    for (const name of [
      "keys",
      "config",
      "files",
      "layout",
      "cli",
      "terminals",
      "faq",
      "CONTRIBUTING",
    ]) {
      assert.ok(readme.includes(`(docs/${name}.md)`), name)
    }
  })
})

describe("the pictures of the README", () => {
  const readme = read("README.md")

  test("have an alternative text, and are files of the repository", () => {
    const written = [...readme.matchAll(/!\[([^\]]*)\]\(([^)\s]+)\)/g)].map(
      ([, alt = "", path = ""]) => ({ alt, path }),
    )
    const tags = [...readme.matchAll(/<img [^>]*>/g)].map(([tag]) => ({
      alt: /alt="([^"]*)"/.exec(tag)?.[1] ?? "",
      path: /src="([^"]*)"/.exec(tag)?.[1] ?? "",
    }))
    assert.ok(tags.length > 0)
    for (const { alt, path } of [...tags, ...written]) {
      assert.ok(alt.length > 20, `The picture ${path} needs a text that says what it shows`)
      assert.ok(existsSync(join(root, path)), `There is no file ${path}`)
    }
  })
})

describe("the videos of the README", () => {
  const readme = read("README.md")
  const address =
    "https://github\\.com/user-attachments/assets/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"

  /** The videos of a text: GitHub shows a player for an address that is a paragraph of its own. */
  function videosIn(text: string): string[] {
    return text.split("\n\n").filter((block) => new RegExp(`^${address}$`).test(block.trim()))
  }

  test("come after a paragraph, one in each feature", () => {
    const features = readme.split("\n## Features\n")[1]?.split("\n## ")[0] ?? ""
    const sections = features.split("\n### ").slice(1)
    assert.ok(sections.length > 5)
    for (const section of sections) {
      const [title = "", paragraph = "", video = ""] = section.split("\n\n")
      assert.match(paragraph, /^(?!https:)[^![|].{80,}$/, `"${title}" must start with a paragraph`)
      assert.equal(videosIn(video).length, 1, `"${title}" must have a video after its paragraph`)
      assert.equal(videosIn(section).length, 1, `"${title}" must have only one video`)
    }
  })

  test("are alone on their line, and shown once", () => {
    const all = readme.match(/https:\/\/github\.com\/user-attachments\/[^\s)">]*/g) ?? []
    assert.ok(all.length > 0)
    assert.deepEqual(
      videosIn(readme).map((video) => video.trim()),
      all,
    )
    assert.equal(new Set(all).size, all.length)
  })

  test("an address that is not alone, or not one of a file, is not a video", () => {
    const video = "https://github.com/user-attachments/assets/00000000-0000-4000-8000-000000000000"
    assert.deepEqual(videosIn(`Text.\n\n${video}\n`), [`${video}\n`])
    assert.deepEqual(videosIn(`Text.\n${video}\n\n[a](${video})\n\n${video}0`), [])
  })
})
