import assert from "node:assert/strict"
import { describe, test } from "node:test"
import type { Report, ReportBlock } from "../core/index.ts"
import { parseReport, patchReport } from "./report-format.ts"
import { parseToml, TomlError, TomlList } from "./toml/parse.ts"

const ref = { scope: "repo", name: "sales" } as const
const file = "sales.toml"
const snippets = new Set(["revenue-by-month", "sales/pending"])

const read = (text: string) => parseReport(ref, text, file, snippets)
/** Reads a text that has no mistake. */
function report(text: string): Report {
  const { value, problems } = read(text)
  assert.deepEqual(problems, [])
  return value
}
const titles = ({ blocks }: Report) => blocks.map(({ title }) => title)

/** A hand-written file, with spellings that PostuiSQL does not use itself. */
const dashboard = `# Shown on Mondays
title = "Sales dashboard"
refresh = "60s"            # optional

[params]
since = "2026-01-01"
top = 10

# The big one
[[blocks]]
title = "Revenue by month"
query = 'queries/revenue-by-month.sql'   # or: sql = "SELECT ..."
type = "bar"
x = "month"
y = "revenue"
row = 1
width = 2

[[blocks]]
sql = """
SELECT count(*) AS n
FROM orders"""
type = "value"
y = [ "n" ]

# What to ship
[[blocks]]
title = "Pending"
query = "queries/sales/pending.sql"
type = "table"
row = 2
`

const block: ReportBlock = {
  title: "New",
  source: { kind: "sql", sql: "SELECT 1 AS n" },
  chart: { type: "value", x: null, y: ["n"], series: null, decimals: null },
  row: 3,
  width: 1,
}

describe("reading", () => {
  test("every field of a report and of its blocks", () => {
    assert.deepEqual(report(dashboard), {
      ...ref,
      title: "Sales dashboard",
      refreshSeconds: 60,
      params: [
        { name: "since", value: "2026-01-01" },
        { name: "top", value: "10" },
      ],
      blocks: [
        {
          title: "Revenue by month",
          source: { kind: "snippet", name: "revenue-by-month" },
          chart: { type: "bar", x: "month", y: ["revenue"], series: null, decimals: null },
          row: 1,
          width: 2,
        },
        {
          title: "",
          source: { kind: "sql", sql: "SELECT count(*) AS n\nFROM orders" },
          chart: { type: "value", x: null, y: ["n"], series: null, decimals: null },
          row: 1,
          width: 1,
        },
        {
          title: "Pending",
          source: { kind: "snippet", name: "sales/pending" },
          chart: { type: "table", x: null, y: [], series: null, decimals: null },
          row: 2,
          width: 1,
        },
      ],
    })
  })

  test("an empty file is a report without blocks, titled by its name", () => {
    assert.deepEqual(report(""), {
      ...ref,
      title: "sales",
      refreshSeconds: null,
      params: [],
      blocks: [],
    })
  })

  test("every chart type, with a series", () => {
    for (const type of ["bar", "stacked-bar", "hbar-stacked", "line", "area", "value", "table"]) {
      const { blocks } = report(
        `[[blocks]]\nsql = "x"\ntype = "${type}"\nx = "a"\ny = ["b", "c"]\nseries = "d"\n`,
      )
      assert.deepEqual(blocks[0]?.chart, {
        type,
        x: "a",
        y: ["b", "c"],
        series: "d",
        decimals: null,
      })
    }
  })

  test("decimals go from 0 to 9", () => {
    const decimals = (written: string) =>
      report(`[[blocks]]\nsql = "x"\ntype = "table"\n${written}`).blocks[0]?.chart.decimals
    assert.deepEqual(["", "decimals = 0", "decimals = 9"].map(decimals), [null, 0, 9])
  })

  test("refresh takes seconds, minutes and hours", () => {
    const seconds = (refresh: string) => report(`refresh = "${refresh}"`).refreshSeconds
    assert.deepEqual(["1s", "90s", "5m", "24h"].map(seconds), [1, 90, 300, 86_400])
  })

  test("a parameter default can be a number or a boolean", () => {
    const { params } = report('[params]\na = 1.5\nb = true\nc = ""\n"é" = "x"\n')
    assert.deepEqual(
      params.map(({ value }) => value),
      ["1.5", "true", "", "x"],
    )
  })

  test("a text that is not TOML is refused with its position", () => {
    assert.throws(
      () => read('title = "a"\nblocks = nope\n'),
      (error) => error instanceof TomlError && error.line === 2,
    )
  })
})

describe("a block with a mistake is reported by name and left out", () => {
  const cases: [what: string, lines: string, key: string, message: RegExp][] = [
    [
      "query and sql",
      'query = "queries/revenue-by-month.sql"\nsql = "SELECT 1"\ntype = "table"',
      "blocks[2]",
      /has both query and sql\. Keep only one/,
    ],
    ["no query and no sql", 'type = "table"', "blocks[2]", /has neither query nor sql\. Add query/],
    ["an empty sql", 'sql = " "\ntype = "table"', "blocks[2].sql", /not a statement in quotes/],
    ["a query that is not text", 'query = 1\ntype = "table"', "blocks[2].query", /not the path/],
    ["no type", 'sql = "x"', "blocks[2].type", /has no type\. Use one of bar, stacked-bar/],
    [
      "an unknown type",
      'sql = "x"\ntype = "pie"',
      "blocks[2].type",
      /has the type "pie", which is not known\. Use one of bar/,
    ],
    ["no x", 'sql = "x"\ntype = "bar"\ny = ["a"]', "blocks[2].x", /needs x to draw a bar/],
    ["no y", 'sql = "x"\ntype = "value"\ny = []', "blocks[2].y", /needs y to draw a value/],
    ["a wrong x", 'sql = "x"\ntype = "table"\nx = 1', "blocks[2].x", /not the name of a column/],
    ["a wrong y", 'sql = "x"\ntype = "table"\ny = ["a", 1]', "blocks[2].y", /not a list of col/],
    [
      "a wrong series",
      'sql = "x"\ntype = "table"\nseries = ""',
      "blocks[2].series",
      /not the name of a column/,
    ],
  ]
  for (const [what, lines, key, message] of cases) {
    test(what, () => {
      const good = '[[blocks]]\ntitle = "Good"\nsql = "SELECT 1"\ntype = "table"\n'
      const { value, problems } = read(`${good}[[blocks]]\ntitle = "Bad"\n${lines}\n${good}`)
      assert.deepEqual(titles(value), ["Good", "Good"])
      assert.equal(problems.length, 1)
      const problem = problems[0]
      assert.deepEqual([problem?.file, problem?.line, problem?.key], [file, null, key])
      assert.match(problem?.message ?? "", message)
      assert.ok(problem?.message.startsWith("sales.toml: Block 2 (Bad) "), problem?.message)
      assert.ok(problem?.message.endsWith(" The block is left out."), problem?.message)
    })
  }

  test("a query that leads out of queries/ or is not a snippet", () => {
    for (const path of [
      "revenue.sql",
      "queries/revenue",
      "queries/../profiles.sql",
      "/queries/a.sql",
      "queries//a.sql",
      "queries/.a.sql",
      "queries\\\\a.sql",
    ]) {
      const { value, problems } = read(`[[blocks]]\nquery = "${path}"\ntype = "table"\n`)
      assert.deepEqual(value.blocks, [], path)
      assert.match(problems[0]?.message ?? "", /Block 1 has a query that is not the path of a/)
    }
  })

  test("a list that holds something else than blocks", () => {
    const { value, problems } = read('blocks = [1, { sql = "x", type = "table" }]')
    assert.equal(value.blocks.length, 1)
    assert.match(problems[0]?.message ?? "", /Block 1 must be a section that starts with \[\[/)
  })
})

test("a missing snippet is reported and every block stays", () => {
  const { value, problems } = read(dashboard.replace("sales/pending", "sales/Pending"))
  assert.deepEqual(titles(value), ["Revenue by month", "", "Pending"])
  assert.deepEqual(problems, [
    {
      file,
      line: null,
      key: "blocks[3].query",
      message:
        "sales.toml: Block 3 (Pending) uses queries/sales/Pending.sql, which does not exist. Check the path, capital letters included. The other blocks still work.",
    },
  ])
})

describe("other mistakes are reported and ignored", () => {
  const block = '[[blocks]]\nsql = "x"\ntype = "table"\n'
  const cases: [text: string, key: string, message: RegExp][] = [
    ["title = 3", "title", /title must be text in quotes\. It is ignored\.$/],
    ["refesh = 3", "refesh", /refesh is not known\. The keys of a report are title, refresh/],
    ["refresh = 60", "refresh", /refresh must be a time from "1s" to "24h"/],
    ['refresh = "0s"', "refresh", /must be a time/],
    ['refresh = "25h"', "refresh", /must be a time/],
    ['refresh = "1 day"', "refresh", /must be a time/],
    ["params = 3", "params", /params must be a section that starts with \[params\]/],
    ['params."a b" = 3', 'params."a b"', /must be a name made of letters, digits and _/],
    ["params.a = [1]", "params.a", /must be text in quotes, a number, true or false/],
    ['[blocks]\nsql = "x"', "blocks", /must be a list: start each block with \[\[blocks\]\]/],
    [`${block}title = 1`, "blocks[1].title", /Block 1 has a title that is not text/],
    [`${block}row = 0`, "blocks[1].row", /has a row that is not a whole number from 1\. 1 is/],
    [`${block}width = 1.5`, "blocks[1].width", /has a width that is not a whole number from 1/],
    [`${block}decimals = 10`, "blocks[1].decimals", /has decimals that are not a whole number/],
    [`${block}decimals = "2"`, "blocks[1].decimals", /from 0 to 9\. It is ignored\.$/],
    [`${block}colour = 1`, "blocks[1].colour", /has colour, which is not known\. The keys of a/],
  ]
  for (const [text, key, message] of cases) {
    test(JSON.stringify(text), () => {
      const { value, problems } = read(text)
      assert.deepEqual(
        problems.map((problem) => problem.key),
        [key],
      )
      assert.match(problems[0]?.message ?? "", message)
      assert.equal(value.title, "sales")
      assert.equal(value.refreshSeconds, null)
      assert.deepEqual(value.params, [])
      if (text.startsWith("[[")) {
        assert.deepEqual([value.blocks[0]?.row, value.blocks[0]?.width], [1, 1])
      }
    })
  }
})

describe("writing", () => {
  const patch = (next: Report, text = dashboard) => patchReport(text, next, file)
  const original = report(dashboard)

  test("a report that did not change is byte-identical", () => {
    for (const text of [dashboard, dashboard.replaceAll("\n", "\r\n"), `\ufeff${dashboard}`]) {
      assert.equal(patch(report(text), text), text)
    }
  })

  test("a new file has every block in order and reads the same", () => {
    const text = patch(original, "")
    assert.equal(
      text,
      `title = "Sales dashboard"
refresh = "60s"

[params]
since = "2026-01-01"
top = "10"

[[blocks]]
title = "Revenue by month"
query = "queries/revenue-by-month.sql"
type = "bar"
x = "month"
y = ["revenue"]
row = 1
width = 2

[[blocks]]
sql = """
SELECT count(*) AS n
FROM orders"""
type = "value"
y = ["n"]
row = 1
width = 1

[[blocks]]
title = "Pending"
query = "queries/sales/pending.sql"
type = "table"
row = 2
width = 1
`,
    )
    assert.deepEqual(report(text), original)
  })

  test("changing one value rewrites only its line", () => {
    const [first, ...others] = original.blocks
    assert.ok(first)
    const wider = { ...original, blocks: [{ ...first, width: 3 }, ...others] }
    assert.equal(patch(wider), dashboard.replace("width = 2", "width = 3"))
    assert.equal(
      patch({ ...original, title: "Money", refreshSeconds: 7200 }),
      dashboard.replace("Sales dashboard", "Money").replace('"60s"', '"2h"'),
    )
    const params = [{ name: "since", value: "2026-02-01" }, ...original.params.slice(1)]
    assert.equal(patch({ ...original, params }), dashboard.replace("2026-01-01", "2026-02-01"))
  })

  test("what is removed leaves the file", () => {
    const text = patch({ ...original, refreshSeconds: null, params: [], blocks: [] })
    assert.equal(text, '# Shown on Mondays\ntitle = "Sales dashboard"\n')
    const second = patch({ ...original, blocks: original.blocks.slice(1) })
    assert.ok(!second.includes("The big one") && second.includes("# What to ship"))
    assert.deepEqual(titles(report(second)), ["", "Pending"])
  })

  test("blocks keep the order they are given in", () => {
    const [first, second, third] = original.blocks
    assert.ok(first && second && third)
    for (const blocks of [
      [third, second, first],
      [second, third, first],
      [block, first, second, third],
      [first, block, third],
      [second, second, block],
    ]) {
      const next = { ...original, blocks }
      assert.deepEqual(report(patch(next)), next)
    }
  })

  test("a block that moves takes its comments and its unknown keys with it", () => {
    const one =
      '# The first\n[[blocks]]\ntitle = "A"\nsql = "a" # short\ntype = "table"\nnote = 1\n'
    const two = '# The second\n[[blocks]]\ntitle = "B"\nsql = "b"\ntype = "table"\n'
    const three = '[[blocks]]\ntitle = "C"\nsql = "c"\ntype = "table"'
    const text = `# Above\n\n${one}\n${two}\n\n${three}`
    const { value } = read(text)
    const [a, b, c] = value.blocks
    assert.ok(a && b && c)
    assert.equal(
      patch({ ...value, blocks: [c, a, b] }, text),
      `# Above\n\n${three}\n\n${one}\n\n${two.trimEnd()}`,
    )
    // Also when it changes meanwhile, or when another one goes.
    assert.equal(
      patch({ ...value, blocks: [{ ...b, row: 2 }, a, c] }, text),
      `# Above\n\n${two}row = 2\n\n${one}\n\n${three}`,
    )
    assert.equal(
      patch({ ...value, blocks: [c, a] }, text),
      `# Above\n\n${three}\n\n${one.trimEnd()}`,
    )
  })

  test("mistakes and unknown keys stay in the file", () => {
    const wrong = '[[blocks]]\n# to fix\ntitle = "Bad"\ntype = "pie"\n'
    const text = `owner = "ada"\n\n${wrong}\n[[blocks]]\ntitle = "A"\nsql = "a"\ntype = "table"\nnote = "x"\n\n${wrong}\n[[blocks]]\ntitle = "B"\nsql = "b"\ntype = "table"\n`
    const { value } = read(text)
    assert.deepEqual(titles(value), ["A", "B"])
    const written = (blocks: readonly ReportBlock[]) => {
      const table = parseToml(patch({ ...value, blocks }, text), file)
      assert.equal(table.owner, "ada")
      return table.blocks instanceof TomlList
        ? table.blocks.items.map((item) =>
            typeof item === "object" && "title" in item ? item.title : "",
          )
        : []
    }
    const [a, b] = value.blocks
    assert.ok(a && b)
    assert.deepEqual(written([a, b, block]), ["Bad", "A", "Bad", "B", "New"])
    assert.deepEqual(written([a]), ["Bad", "A", "Bad"])
    assert.deepEqual(written([b]), ["Bad", "Bad", "B"])
    assert.deepEqual(written([]), ["Bad", "Bad"])
    const changed = patch({ ...value, blocks: [{ ...a, row: 4 }, b] }, text)
    assert.equal(changed, text.replace('note = "x"\n', 'note = "x"\nrow = 4\n'))
  })

  test("a report that could not be read back is refused", () => {
    const [first] = original.blocks
    assert.ok(first)
    const withBlock = (change: Partial<ReportBlock>) => ({
      ...original,
      blocks: [{ ...first, ...change }],
    })
    const chart = { type: "bar", x: null, y: ["a"], series: null, decimals: null } as const
    const cases: [Report, RegExp][] = [
      [withBlock({ width: 0 }), /cannot be saved\. Block 1 \(Revenue by month\) has a width/],
      [withBlock({ row: 1.5 }), /has a row that/],
      [withBlock({ chart: { ...first.chart, decimals: 10 } }), /has decimals that/],
      [withBlock({ chart }), /needs x to draw a bar/],
      [withBlock({ source: { kind: "snippet", name: "../a" } }), /not the path of a snippet/],
      [withBlock({ source: { kind: "sql", sql: "" } }), /not a statement/],
      [{ ...original, refreshSeconds: 0 }, /refresh must be a time/],
      [{ ...original, refreshSeconds: 1.5 }, /refresh must be a time/],
      [{ ...original, params: [{ name: "a b", value: "" }] }, /params\."a b" must be a name/],
      [
        { ...original, params: [...original.params, ...original.params] },
        /parameter since is given twice/,
      ],
    ]
    for (const [next, message] of cases) {
      assert.throws(() => patch(next), message)
      assert.throws(() => patch(next, ""), message)
    }
  })

  test("a section with the wrong shape is never replaced", () => {
    const params = [{ name: "a", value: "1" }]
    const next = { ...original, blocks: [block], params: [] }
    assert.throws(() => patch(next, "[blocks]\nx = 1\n"), /each block must start with \[\[blocks/)
    assert.throws(() => patch({ ...next, params }, "params = 1\n"), /must be a \[params\] section/)
  })

  test("any change reads back the same", () => {
    let seed = 32
    const random = (limit: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648
      return Math.floor((seed / 2_147_483_648) * limit)
    }
    const pick = <T>(items: readonly T[], other: T): T => items[random(items.length)] ?? other
    const randomBlock = (): ReportBlock => ({
      title: pick(["", "A", 'B "b"', "é\n😀"], ""),
      source: pick<ReportBlock["source"]>(
        [
          { kind: "sql", sql: 'SELECT """x\\"\r\n\tFROM t"' },
          { kind: "sql", sql: "SELECT 1" },
          { kind: "snippet", name: "revenue-by-month" },
        ],
        block.source,
      ),
      chart: {
        type: pick(["bar", "table"], "table"),
        x: "m",
        y: pick([["a"], ["a", "b, c"]], ["a"]),
        series: pick([null, "s"], null),
        decimals: pick([null, 0, 2], null),
      },
      row: 1 + random(3),
      width: 1 + random(3),
    })
    for (let round = 0; round < 300; round += 1) {
      let text = pick([dashboard, "", dashboard.replaceAll("\n", "\r\n")], "")
      for (let step = 0; step < 6; step += 1) {
        const { value } = read(text)
        const blocks = [...value.blocks]
        const at = random(blocks.length + 1)
        const added = [[], [randomBlock()], [...blocks.slice(0, 1)]][random(3)] ?? []
        blocks.splice(at, random(3), ...added)
        const next: Report = {
          ...value,
          title: pick(["Sales", "Money"], ""),
          refreshSeconds: pick([null, 60, 61, 3600, 5400], null),
          params: pick([value.params, [], [{ name: "since", value: "it's" }]], []),
          blocks,
        }
        text = patch(next, text)
        assert.deepEqual(report(text), next)
      }
    }
  })
})
