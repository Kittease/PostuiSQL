import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { maxDepth, parseToml, TomlList, type TomlTable, type TomlValue } from "./parse.ts"
import { patchToml, renameTomlKey, reorderTomlTables } from "./patch.ts"

const parse = (text: string) => parseToml(text, "config.toml")
const list = (...items: TomlValue[]) => new TomlList(items)

/** Reads a text, lets `change` modify the values, and returns the text patched with them. */
function edit(text: string, change: (values: never) => void): string {
  const next = parse(text)
  change(next as never)
  const patched = patchToml(text, next, "config.toml")
  assert.deepEqual(parse(patched), next)
  return patched
}

const profiles = `# Shared by the team. Ask before changing.

# The database of the compose file
[profiles.shop-local]
port     = 5432          # published by docker
host     = "localhost"
database = 'shop'
read_only = false
# sslmode = "require"

# Reporting replica
[profiles.replica]
host = "replica.example.com"
schemas = [
  "public",  # tables
  "audit",
]

[ui]
mouse = true
`

type Profiles = {
  profiles: Record<string, Record<string, TomlValue>>
  ui: Record<string, TomlValue>
}

describe("changing a value", () => {
  test("keeps order, comments and spacing of everything else", () => {
    const patched = edit(profiles, (v: Profiles) => {
      v.profiles["shop-local"] = { ...v.profiles["shop-local"], port: 6543 }
    })
    assert.equal(patched, profiles.replace("5432 ", "6543 "))
  })

  test("returns the same text when nothing changes, whatever the order of the keys", () => {
    const { profiles: names, ui } = parse(profiles) as unknown as Profiles
    assert.equal(patchToml(profiles, { ui, profiles: names }, "config.toml"), profiles)
  })

  test("keeps the comments of a list when one item changes", () => {
    const patched = edit(profiles, (v: Profiles) => {
      v.profiles.replica = { ...v.profiles.replica, schemas: list("sales", "audit") }
    })
    assert.equal(patched, profiles.replace('"public"', '"sales"'))
  })

  test("a list that grows stays on several lines", () => {
    const patched = edit("a = [\n  1,\n]\nb = [1]\n", (v: TomlTable) => {
      v.a = list(1, 2)
      v.b = list(1, 2)
    })
    assert.equal(patched, "a = [\n  1,\n  2,\n]\nb = [1, 2]\n")
  })

  test("reaches into inline tables", () => {
    const text = "p = { host = 'a',  port = 1 } # c\n"
    const patched = edit(text, (v: { p: TomlTable }) => {
      v.p.port = 2
    })
    assert.equal(patched, "p = { host = 'a',  port = 2 } # c\n")
  })

  test("text of several lines stays readable", () => {
    const sql = 'SELECT "a\\b"\n\tFROM """t"""\nWHERE c = "d"'
    const patched = edit("sql = 'SELECT 1' # q\n", (v: TomlTable) => {
      v.sql = sql
    })
    assert.equal(
      patched,
      'sql = """\nSELECT "a\\\\b"\n\tFROM ""\\"t""\\"\nWHERE c = "d\\"""" # q\n',
    )
  })

  test("Windows line ends and the byte order mark are kept", () => {
    const text = "\uFEFF[a]\r\nx = 1\r\n"
    const patched = edit(text, (v: { a: TomlTable; b: TomlTable }) => {
      v.a.y = "1\n2"
      v.b = { z: true }
    })
    assert.equal(patched, '\uFEFF[a]\r\nx = 1\r\ny = """\r\n1\r\n2"""\r\n\r\n[b]\r\nz = true\r\n')
  })
})

describe("adding", () => {
  test("a key goes after the last key of its table", () => {
    const patched = edit(profiles, (v: Profiles) => {
      v.profiles["shop-local"] = { ...v.profiles["shop-local"], user: "ada" }
    })
    assert.equal(patched, profiles.replace("read_only = false\n", '$&user = "ada"\n'))
  })

  test("a table goes after its siblings and changes nothing else", () => {
    const patched = edit(profiles, (v: Profiles) => {
      v.profiles["my db"] = { host: "h" }
    })
    assert.equal(patched, profiles.replace("[ui]", '[profiles."my db"]\nhost = "h"\n\n[ui]'))
  })

  test("a top-level key goes above the first table, below the comment of the file", () => {
    const patched = edit("# file\n[ui]\nmouse = true\n", (v: TomlTable) => {
      v.title = "x"
    })
    assert.equal(patched, '# file\ntitle = "x"\n\n[ui]\nmouse = true\n')
  })

  test("a key of a table that has no header gives it one", () => {
    const patched = edit("[a.b]\nx = 1\n", (v: { a: TomlTable }) => {
      v.a.y = 2
    })
    assert.equal(patched, "[a]\ny = 2\n\n[a.b]\nx = 1\n")
  })

  test("a key of a dotted table stays dotted", () => {
    const patched = edit("[t]\na.b = 1\nc = 2\n", (v: { t: { a: TomlTable } }) => {
      v.t.a.d = { e: 3 }
    })
    assert.equal(patched, "[t]\na.b = 1\na.d = { e = 3 }\nc = 2\n")
  })

  test("to a file without a final line end", () => {
    const patched = edit("a = 1", (v: TomlTable) => {
      v.b = 2
      v.c = { d: 3 }
    })
    assert.equal(patched, "a = 1\nb = 2\n\n[c]\nd = 3\n")
  })
})

describe("removing", () => {
  test("a table takes the comments that touch it and leaves the others", () => {
    const patched = edit(profiles, (v: Profiles) => {
      delete v.profiles["shop-local"]
    })
    const start = profiles.indexOf("# The database")
    const end = profiles.indexOf("# Reporting")
    assert.equal(patched, profiles.slice(0, start) + profiles.slice(end))
  })

  test("the last table leaves no blank line at the end", () => {
    const patched = edit(profiles, (v: Partial<Profiles>) => {
      delete v.ui
    })
    assert.equal(patched, profiles.slice(0, profiles.indexOf("\n[ui]")))
  })

  test("a key takes the comments directly above it", () => {
    const patched = edit("[a]\nx = 1\n# about y\ny = 2 # y\nz = 3\n", (v: { a: TomlTable }) => {
      delete v.a.y
    })
    assert.equal(patched, "[a]\nx = 1\nz = 3\n")
  })
})

describe("arrays of tables", () => {
  const report = `title = "Sales"

# First
[[blocks]]
title = "a"

# Second
[[blocks]]
title = "b"
y = ["n"] # axis

# Third
[[blocks]]
title = "c"
`
  /** Changes the blocks of the report above. */
  const editBlocks = (change: (blocks: TomlValue[]) => void) =>
    edit(report, (v: { blocks: TomlList }) => {
      const blocks = [...v.blocks.items]
      change(blocks)
      v.blocks = new TomlList(blocks)
    })
  const second = report.slice(report.indexOf("# Second"), report.indexOf("# Third"))

  test("changing one keeps the others", () => {
    const patched = editBlocks((blocks) => {
      blocks[1] = { title: "B", y: list("n") }
    })
    assert.equal(patched, report.replace('"b"', '"B"'))
  })

  test("removing one in the middle keeps the comments of the others with them", () => {
    const patched = editBlocks((blocks) => {
      blocks.splice(1, 1)
    })
    assert.equal(patched, report.replace(second, ""))
  })

  test("adding at the end, in the middle and at the start", () => {
    const block = { title: "new", width: 2 }
    const text = '[[blocks]]\ntitle = "new"\nwidth = 2\n'
    const added = (index: number) =>
      editBlocks((blocks) => {
        blocks.splice(index, 0, block)
      })
    assert.equal(added(3), `${report}\n${text}`)
    assert.equal(added(1), report.replace("# Second", `${text}\n# Second`))
    assert.equal(added(0), report.replace("# First", `${text}\n# First`))
  })
})

test("a new file is written from nothing", () => {
  const values: TomlTable = {
    title: "Sales",
    empty: {},
    profiles: { shop: { port: 5432, ratio: 0.5, tags: list("a"), options: { "a b": true } } },
    blocks: list({ y: list("n") }, { sub: { z: 1 } }),
  }
  const text = patchToml("", values, "report.toml")
  assert.deepEqual(parse(text), values)
  assert.equal(
    text,
    `title = "Sales"

[empty]

[profiles.shop]
port = 5432
ratio = 0.5
tags = ["a"]

[profiles.shop.options]
"a b" = true

[[blocks]]
y = ["n"]

[[blocks]]

[blocks.sub]
z = 1
`,
  )
})

test("a file with a syntax error is refused, not overwritten", () => {
  assert.throws(() => patchToml("a = \n", { a: 1 }, "config.toml"), /^TomlError: config.toml:1:5: /)
})

describe("a file nested as deep as allowed", () => {
  const names = (count: number) => Array.from({ length: count }, () => "a").join(".")
  const cases: [name: string, text: string][] = [
    ["lists", `a = ${"[".repeat(maxDepth)}1${"]".repeat(maxDepth)} # deep\n`],
    ["inline tables", `a = ${"{ a = ".repeat(maxDepth)}1${" }".repeat(maxDepth)} # deep\n`],
    ["a dotted key", `${names(maxDepth + 1)} = 1 # deep\n`],
    ["a header", `[${names(maxDepth)}]\na = 1 # deep\n`],
    ["a list of tables", `[[${names(maxDepth - 1)}]]\na = 1 # deep\n`],
  ]
  for (const [name, text] of cases) {
    test(name, () => {
      const next = parse(text.replace("1", "2"))
      assert.equal(patchToml(text, next, "config.toml"), text.replace("1", "2"))
      // Written again from nothing, in another notation, it is not deeper.
      assert.deepEqual(parse(patchToml("", next, "config.toml")), next)
      assert.equal(patchToml(text, {}, "config.toml"), "")
    })
  }
})

describe("renaming", () => {
  const rename = (text: string, path: string[], name: string) =>
    renameTomlKey(text, path, name, "config.toml")

  test("a table, with its sub-tables, keeps its place and comments", () => {
    const text = `${profiles}[profiles.replica.options] # more\na = 1\n`
    assert.equal(
      rename(text, ["profiles", "replica"], "my replica"),
      text.replaceAll("[profiles.replica", '[profiles."my replica"'),
    )
  })

  test("a key, also in an inline table and with a byte order mark", () => {
    assert.equal(rename("a.b = 1\na.c = 2 # c\n", ["a"], "z"), "z.b = 1\nz.c = 2 # c\n")
    assert.equal(rename("\uFEFFp = { x = 1 }\n", ["p", "x"], "y"), "\uFEFFp = { y = 1 }\n")
    assert.equal(rename(profiles, ["ui"], "ui"), profiles)
  })

  test("a missing name or a name that is taken is refused", () => {
    assert.throws(() => rename(profiles, ["profiles", "nope"], "x"), {
      message: "config.toml has no profiles.nope to rename.",
    })
    assert.throws(() => rename(profiles, ["profiles", "replica"], "shop-local"), {
      message: "config.toml already has profiles.shop-local.",
    })
  })
})

describe("any change", () => {
  const sources = [
    "",
    profiles,
    "a.b.c = 1\na.d = 2\n[a.e]\nx = 1\n[f]\ng.h = { i.j = 1, k = [1, {l = 2}] }\n",
    "[[a]]\n[[a.b]]\nc = 1\n[[a.b]]\n[a.d.e]\n[[a]]\nb = []\n[z]\n[a.d]\nc = 2",
    "# top\n[a.b.c]\nd = 1\n# tail\n\n# loose\n\n[b]\n[a]\nc = 1\n# end",
  ]
  const names = ["a", "b", "c", "d", "e", "x y"]

  /** Returns numbers that look random but are the same at each run. */
  function generator(seed: number): (limit: number) => number {
    let state = seed
    return (limit) => {
      state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff
      return (state >>> 8) % limit
    }
  }

  function value(random: (limit: number) => number, depth: number): TomlValue {
    switch (random(depth > 0 ? 8 : 4)) {
      case 0:
        return random(100) - 50
      case 1:
        return random(2) === 0
      case 2:
        return ["", 'q"', "é\\", '"""', "l1\nl2\r\n", "\u0001\t", "'"][random(7)] ?? ""
      case 3:
        return [1.5, 1e21, 2 ** 60, Number.NaN, Number.POSITIVE_INFINITY][random(5)] ?? 0
      case 4:
        return list(...Array.from({ length: random(3) }, () => value(random, depth - 1)))
      case 5:
        return list(...Array.from({ length: random(4) }, () => table(random, depth - 1)))
      default:
        return table(random, depth - 1)
    }
  }

  function table(random: (limit: number) => number, depth: number): TomlTable {
    const result: TomlTable = {}
    for (let count = random(4); count > 0; count--) {
      result[names[random(names.length)] ?? "a"] = value(random, depth)
    }
    return result
  }

  /** Returns a copy of a value where a few parts are changed, added or removed. */
  function mutate(random: (limit: number) => number, current: TomlValue): TomlValue {
    if (random(12) === 0) {
      return value(random, 2)
    }
    if (current instanceof TomlList) {
      const items = current.items.flatMap((item) => (random(6) === 0 ? [] : [mutate(random, item)]))
      if (random(4) === 0) {
        items.splice(random(items.length + 1), 0, value(random, 2))
      }
      return list(...items)
    }
    if (typeof current !== "object") {
      return current
    }
    return mutateTable(random, current)
  }

  function mutateTable(random: (limit: number) => number, current: TomlTable): TomlTable {
    const result: TomlTable = {}
    for (const [key, item] of Object.entries(current)) {
      if (random(6) !== 0) {
        result[key] = mutate(random, item)
      }
    }
    if (random(3) === 0) {
      result[names[random(names.length)] ?? "a"] = value(random, 2)
    }
    return result
  }

  test("gives a text that holds exactly the new values", () => {
    for (let seed = 1; seed <= 3000; seed++) {
      const random = generator(seed)
      let text = sources[seed % sources.length] ?? ""
      if (seed % 2 === 0) {
        text = text.replaceAll("\n", "\r\n")
      }
      for (let step = 0; step < 4; step++) {
        const next = mutateTable(random, parse(text))
        const patched = patchToml(text, next, "config.toml")
        assert.deepEqual(
          parse(patched),
          next,
          `seed ${seed}, step ${step}:\n${text}\n---\n${patched}`,
        )
        assert.equal(patchToml(patched, next, "config.toml"), patched)
        text = patched
      }
    }
  })
})

describe("ordering tables", () => {
  const order = (text: string, ...places: number[]) =>
    reorderTomlTables(text, "a", places, "config.toml")
  const text = "x = 1\n\n# one\n[[a]]\nn = 1\n[a.b]\nm = 1\n\n[[a]]\nn = 2\n[c]\n\n[[a]]\nn = 3"

  test("each one takes its comments and its sub-tables, and the rest stays", () => {
    assert.equal(
      order(text, 2, 0, 1),
      "x = 1\n\n[[a]]\nn = 3\n\n# one\n[[a]]\nn = 1\n[a.b]\nm = 1\n[c]\n\n[[a]]\nn = 2",
    )
    assert.equal(
      order(`\uFEFF${text.replaceAll("\n", "\r\n")}`, 2, 0, 1),
      `\uFEFF${order(text, 2, 0, 1).replaceAll("\n", "\r\n")}`,
    )
  })

  test("those that are not named keep their place", () => {
    assert.equal(
      order(text, 2, 0),
      "x = 1\n\n[[a]]\nn = 3\n\n[[a]]\nn = 2\n[c]\n\n# one\n[[a]]\nn = 1\n[a.b]\nm = 1",
    )
  })

  test("nothing changes in the same order, or without such tables", () => {
    assert.equal(order(text, 0, 1, 2), text)
    for (const other of ["", "a = [{ n = 1 }, { n = 2 }]\n", "[a]\nn = 1\n"]) {
      assert.equal(order(other, 1, 0), other)
    }
  })
})
