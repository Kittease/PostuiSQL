// Checks the documents written by hand against the program: the keys and the commands they name
// exist, their example files have no mistake, and their links lead somewhere.
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { describe, test } from "node:test"
import { fileURLToPath } from "node:url"
import { registeredActions } from "../scripts/keys-doc.ts"
import { mainPackageName } from "../scripts/npm-packages.ts"
import { drawScreenshot, withScreenshot } from "../scripts/readme.ts"
import { commands } from "../src/cli/commands/index.ts"
import { parse } from "../src/cli/parse.ts"
import { createConfigService } from "../src/config/service.ts"
import { createFakeServices } from "../src/core/fakes/index.ts"
import { defaultSettings } from "../src/core/index.ts"
import { createApp } from "../src/ui/app.ts"
import { argumentProblem, parseCommand } from "../src/ui/command-line/registry.ts"
import { displayKeys, parseKeys } from "../src/ui/keymap/keys.ts"

const root = fileURLToPath(new URL("..", import.meta.url))
const written = [
  "README.md",
  "docs/files.md",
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
      assert.deepEqual(
        loaded.flatMap(({ problems }) => problems),
        [],
      )
      const files = new Set(examples.map(({ text }) => text.split("\n")[0]))
      const items = loaded.map(({ value }) => value.length)
      // The profiles are all in one file.
      assert.equal((items[0] ?? 0) > 0, true)
      assert.equal((items[1] ?? 0) + (items[2] ?? 0), files.size - 1)
    })
  }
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
    const links = [...proseOf(document).matchAll(/\]\(([^)\s]+)\)/g)].map(([, link = ""]) => link)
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
  })

  test("the README leads to every document for users", () => {
    const readme = read("README.md")
    for (const name of ["keys", "config", "files", "cli", "terminals", "faq", "CONTRIBUTING"]) {
      assert.ok(readme.includes(`(docs/${name}.md)`), name)
    }
  })
})

describe("the picture of the README", () => {
  // Whether it is up to date is checked by the release: every ticket that draws would change it.
  test("shows the interface on the sample data", async () => {
    const screenshot = await drawScreenshot()
    const lines = screenshot.split("\n")
    assert.equal(lines.length, 28)
    assert.match(screenshot, /SELECT \* FROM public\.orders;/)
    assert.match(screenshot, /NORMAL .*shop-local/)
    assert.equal(await drawScreenshot(), screenshot)
  })

  test("takes the place of the one before, and only that", () => {
    const readme = read("README.md")
    const first = withScreenshot(readme, "one")
    assert.ok(first.includes("\n```text\none\n```\n"))
    assert.equal(withScreenshot(withScreenshot(first, "two"), "one"), first)
    const around = readme.split(/<!-- .* -->/)
    assert.ok(first.startsWith(around[0] ?? ""))
    assert.ok(first.endsWith(around.at(-1) ?? ""))
    assert.throws(() => withScreenshot("# Title", "one"), /no place for the picture/)
  })
})
