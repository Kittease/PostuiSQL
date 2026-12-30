import assert from "node:assert/strict"
import { describe, test } from "node:test"
import type { ChartSpec, SnippetParam } from "../core/index.ts"
import {
  chartTypes,
  formatColumn,
  parseColumns,
  parseSnippetHeader,
  patchSnippetHeader,
  type SnippetMetadata,
} from "./snippet-header.ts"

const example = `-- queries/revenue-by-month.sql
-- @title Revenue by month
-- @description Paid and shipped orders
-- @param since date = 2026-01-01
-- @chart bar x=month y=revenue
SELECT to_char(created_at, 'Mon') AS month, sum(total) AS revenue
FROM public.orders
WHERE created_at >= :since
GROUP BY 1;
`
const exampleMetadata: SnippetMetadata = {
  title: "Revenue by month",
  description: "Paid and shipped orders",
  params: [{ name: "since", type: "date", defaultValue: "2026-01-01" }],
  chart: { type: "bar", x: "month", y: ["revenue"], series: null, decimals: null },
}
const empty: SnippetMetadata = { title: null, description: null, params: [], chart: null }
const table: ChartSpec = { type: "table", x: null, y: [], series: null, decimals: null }

const metadataOf = (text: string) => parseSnippetHeader(text).metadata
const patch = (text: string, changes: Partial<SnippetMetadata>) =>
  patchSnippetHeader(text, { ...metadataOf(text), ...changes })

describe("reading", () => {
  test("the example of the specification", () => {
    assert.deepEqual(parseSnippetHeader(example), { metadata: exampleMetadata, problems: [] })
  })

  test("a file without metadata", () => {
    for (const text of ["", "\n", "SELECT 1", "-- a note\nSELECT 1;\n", "/* open"]) {
      assert.deepEqual(parseSnippetHeader(text), { metadata: empty, problems: [] })
    }
  })

  const params: [string, SnippetParam][] = [
    ["id", { name: "id", type: null, defaultValue: null }],
    ["id int", { name: "id", type: "int", defaultValue: null }],
    ["id=5", { name: "id", type: null, defaultValue: "5" }],
    ["n numeric(10, 2) = 1.5", { name: "n", type: "numeric(10, 2)", defaultValue: "1.5" }],
    [
      "at timestamp with time zone = now",
      { name: "at", type: "timestamp with time zone", defaultValue: "now" },
    ],
    ["name text =", { name: "name", type: "text", defaultValue: "" }],
    ["rule text = a = 'b'", { name: "rule", type: "text", defaultValue: "a = 'b'" }],
    ["été date", { name: "été", type: "date", defaultValue: null }],
  ]
  for (const [content, expected] of params) {
    test(`@param ${content}`, () => {
      const { metadata, problems } = parseSnippetHeader(`-- @param ${content}\nSELECT 1`)
      assert.deepEqual(metadata.params, [expected])
      assert.deepEqual(problems, [])
    })
  }

  const charts: [string, ChartSpec][] = [
    [
      "line x=day y=orders,refunds series=region",
      { type: "line", x: "day", y: ["orders", "refunds"], series: "region", decimals: null },
    ],
    [
      'bar  y = "Total, net" , "a ""b""" x = ?column?',
      { type: "bar", x: "?column?", y: ["Total, net", 'a "b"'], series: null, decimals: null },
    ],
    ["value y=total", { type: "value", x: null, y: ["total"], series: null, decimals: null }],
    [
      "hbar-stacked y=paid,due",
      { type: "hbar-stacked", x: null, y: ["paid", "due"], series: null, decimals: null },
    ],
    ["table", { type: "table", x: null, y: [], series: null, decimals: null }],
    [
      "value decimals = 2  y=total",
      { type: "value", x: null, y: ["total"], series: null, decimals: 2 },
    ],
  ]
  for (const [content, expected] of charts) {
    test(`@chart ${content}`, () => {
      const { metadata, problems } = parseSnippetHeader(`-- @chart ${content}\nSELECT 1`)
      assert.deepEqual(metadata.chart, expected)
      assert.deepEqual(problems, [])
    })
  }

  test("metadata may be indented, follow other comments and use any line break", () => {
    for (const lineEnd of ["\n", "\r\n", "\r"]) {
      const lines = [
        "\ufeff/* MIT",
        "-- @title no",
        "*/",
        "",
        "-- note",
        "  --@title Yes ",
        "SELECT 1",
      ]
      const { metadata, problems } = parseSnippetHeader(lines.join(lineEnd))
      assert.deepEqual(metadata, { ...empty, title: "Yes" })
      assert.deepEqual(problems, [])
    }
  })

  test("comments below the first statement are not metadata", () => {
    const text = "-- @title Yes\nSELECT 1 -- @chart nope\n-- @title No\n"
    assert.deepEqual(parseSnippetHeader(text), {
      metadata: { ...empty, title: "Yes" },
      problems: [],
    })
  })
})

describe("wrong lines", () => {
  const wrong: [string, RegExp][] = [
    ["@title", /@title line has no text/],
    ["@description  ", /@description line has no text/],
    ["@titel Orders", /@titel is not known\. Use @title,/],
    ["@param", /needs a name/],
    ["@param 1st int", /needs a name/],
    ["@param since-date date", /needs a name/],
    ["@param :since date", /needs a name/],
    ["@chart", /has no type\. Use one of bar, /],
    ["@chart pie x=a y=b", /pie is not a chart type\. Use one of bar, /],
    ["@chart bar month revenue", /not clear at month revenue/],
    ["@chart bar x=a y=b color=red", /color is not a chart setting/],
    ["@chart bar x=a y=b y=c", /has y twice/],
    ["@chart table decimals=1 decimals=2", /has decimals twice/],
    ["@chart table decimals=", /whole number from 0 to 9 for decimals/],
    ["@chart table decimals=two", /whole number from 0 to 9 for decimals/],
    ["@chart table decimals=10", /whole number from 0 to 9 for decimals/],
    ["@chart table decimals=-1", /whole number from 0 to 9 for decimals/],
    ["@chart bar x=a,b y=c", /only one column for x/],
    ["@chart bar x= y=", /not clear at =/],
    ['@chart bar x="a y=b', /needs a column name after x=/],
    ['@chart bar x="a"y=b', /not clear at y=b/],
    ["@chart bar y=b", /A bar chart needs x=/],
    ["@chart line x=a", /A line chart needs y=/],
    ["@chart value", /A value chart needs y=/],
  ]
  for (const [line, message] of wrong) {
    test(`${line} is reported and the rest is read`, () => {
      const text = `-- first\r\n-- ${line}\r\n-- @param ok\r\nSELECT 1`
      const { metadata, problems } = parseSnippetHeader(text)
      assert.deepEqual(metadata, {
        ...empty,
        params: [{ name: "ok", type: null, defaultValue: null }],
      })
      assert.equal(problems.length, 1)
      assert.equal(problems[0]?.line, 2)
      assert.equal(problems[0]?.key, line.split(" ")[0])
      assert.match(problems[0]?.message ?? "", message)
    })
  }

  test("the first of repeated lines counts", () => {
    const text = `-- @title A
-- @title B
-- @param a int
-- @param a date
-- @chart table
-- @chart value y=n
`
    const { metadata, problems } = parseSnippetHeader(text)
    assert.equal(metadata.title, "A")
    assert.deepEqual(metadata.params, [{ name: "a", type: "int", defaultValue: null }])
    assert.equal(metadata.chart?.type, "table")
    assert.deepEqual(
      problems.map(({ line }) => line),
      [2, 4, 6],
    )
  })
})

describe("writing", () => {
  test("changing the chart leaves every other byte alone", () => {
    const top = "-- by hand\r\n\r\n   --  @title   Orders  \r\n"
    const body = "\r\n\t-- why?\nselect  *\r\n  from t -- @chart bar x=a y=b\n;;  \n\n-- @title end"
    const text = `${top}  -- @chart  bar  x=a  y=b\r\n${body}`
    assert.equal(
      patch(text, {
        chart: { type: "line", x: "day", y: ["n", "Total net"], series: "s", decimals: null },
      }),
      `${top}  -- @chart line x=day y=n,"Total net" series=s\r\n${body}`,
    )
    assert.equal(patch(text, { chart: null }), `${top}${body}`)
  })

  test("new lines go to their usual place, above the SQL", () => {
    assert.equal(patchSnippetHeader("", exampleMetadata).split("\n").length, 5)
    const body = "-- a note\nSELECT 1"
    assert.equal(
      patchSnippetHeader(body, exampleMetadata),
      `-- @title Revenue by month
-- @description Paid and shipped orders
-- @param since date = 2026-01-01
-- @chart bar x=month y=revenue
${body}`,
    )
    assert.equal(
      patch("-- @title T\n-- note\n-- @chart table\nSELECT 1", { description: "D" }),
      "-- @title T\n-- @description D\n-- note\n-- @chart table\nSELECT 1",
    )
    assert.equal(patch("-- @chart table", { title: "T" }), "-- @title T\n-- @chart table")
    assert.equal(patch("-- @title T", { chart: table }), "-- @title T\n-- @chart table")
    assert.equal(patch("\ufeffSELECT 1\r\n", { title: "T" }), "\ufeff-- @title T\r\nSELECT 1\r\n")
  })

  test("parameters are added, changed, removed and reordered", () => {
    const text = `--  @param a  int
-- about b
-- @param b text = x
-- @param c
SELECT :a, :b, :c`
    const [a, b, c] = metadataOf(text).params as [SnippetParam, SnippetParam, SnippetParam]
    const d = { name: "d", type: "date", defaultValue: "" }
    const cases: [SnippetParam[], string][] = [
      [
        [a, b, c, d],
        `--  @param a  int\n-- about b\n-- @param b text = x\n-- @param c\n-- @param d date =`,
      ],
      [[a, c], "--  @param a  int\n-- about b\n-- @param c"],
      [
        [a, { ...b, defaultValue: null }, c],
        "--  @param a  int\n-- about b\n-- @param b text\n-- @param c",
      ],
      [[b, a, c], "-- @param b text = x\n-- about b\n-- @param a int\n-- @param c"],
    ]
    for (const [params, header] of cases) {
      assert.equal(patch(text, { params }), `${header}\nSELECT :a, :b, :c`)
    }
  })

  test("a changed value replaces the wrong and repeated lines of its tag", () => {
    const text = "-- @chart pie\n-- @chart value y=n\n-- @chart table\n-- @titel x\nSELECT 1"
    assert.equal(patch(text, { chart: null }), "-- @titel x\nSELECT 1")
    assert.equal(
      patch(text, { chart: { type: "value", x: null, y: ["m"], series: null, decimals: null } }),
      "-- @chart value y=m\n-- @titel x\nSELECT 1",
    )
  })

  test("changing a parameter removes its repeated lines and keeps the wrong ones", () => {
    assert.equal(
      patch("-- @param a int\n-- @param a date\n-- @param 1\nSELECT :a", {
        params: [{ name: "a", type: "text", defaultValue: null }],
      }),
      "-- @param a text\n-- @param 1\nSELECT :a",
    )
  })

  test("a title of several lines is put on one, and a blank one is removed", () => {
    assert.equal(patch("SELECT 1", { title: " a \r\n\n b " }), "-- @title a b\nSELECT 1")
    assert.equal(patch("-- @title T\nSELECT 1", { title: "  " }), "SELECT 1")
  })

  const param = { name: "a", type: null, defaultValue: null }
  const refused: [string, Partial<SnippetMetadata>, RegExp][] = [
    [
      "a parameter name with a space",
      { params: [{ ...param, name: "a b" }] },
      /a b cannot be saved/,
    ],
    ["an empty parameter name", { params: [{ ...param, name: "" }] }, /cannot be saved/],
    ["a default on two lines", { params: [{ ...param, defaultValue: "1\nDROP" }] }, /one line/],
    ["a type with an equals sign", { params: [{ ...param, type: "a=b" }] }, /cannot be saved/],
    ["two parameters of one name", { params: [param, param] }, /a is declared twice/],
    ["a column on two lines", { chart: { ...table, y: ["a\nb"] } }, /name on one line/],
    ["a bar chart without columns", { chart: { ...table, type: "bar" } }, /needs a column for x/],
  ]
  for (const [name, changes, message] of refused) {
    test(`${name} is refused`, () => {
      assert.throws(() => patch("SELECT 1", changes), message)
    })
  }
})

test("any file is kept by an unchanged header, and any header is read back", () => {
  // A small generator with a fixed seed, so that a failure can be run again.
  let seed = 31
  const below = (limit: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648
    return Math.floor((seed / 2147483648) * limit)
  }
  const pick = <T>(items: readonly T[]): T => items[below(items.length)] as T
  const pieces = [
    "-- @title A",
    "--@title",
    "  -- @description  B  c ",
    "-- @param a int = 1",
    "-- @param b",
    "-- @param a",
    "-- @param 1",
    "-- @chart bar x=a y=b",
    "-- @chart nope",
    '\t-- @chart value y="a b"',
    "-- @other",
    "-- note",
    "/* -- @title X",
    "*/",
    "",
    "  ",
  ]
  const bodies = ["", "SELECT 1", "SELECT 1;\r\n-- @title Z\n", "'open\n-- @chart table", "é😀 $$"]
  const names = ["a", "b", "c_1", "é"]
  const columns = ["a", "Total net", 'q"q', "a,b", "x=y", " ", "?column?"]
  const text = (values: string[]) => (below(3) === 0 ? null : pick(values))

  for (let round = 0; round < 5000; round += 1) {
    const lineEnd = pick(["\n", "\n", "\r\n", "\r"])
    let source = pick(["", "", "\ufeff"])
    for (let count = below(7); count > 0; count -= 1) {
      source += pick(pieces) + lineEnd
    }
    source += pick(bodies)
    const before = metadataOf(source)
    assert.equal(patchSnippetHeader(source, before), source)

    const type = pick(chartTypes)
    const next: SnippetMetadata = {
      title: below(2) === 0 ? before.title : text(["A", "New -- title", "@x"]),
      description: below(2) === 0 ? before.description : text(["D", "é = 1"]),
      params:
        below(2) === 0
          ? before.params
          : names
              .filter(() => below(2) === 0)
              .sort(() => below(3) - 1)
              .map((name) => ({
                name,
                type: text(["int", "text[]"]),
                defaultValue: text(["", "= 1"]),
              })),
      chart:
        below(2) === 0
          ? before.chart
          : {
              type,
              x: pick(columns),
              y: [pick(columns), pick(columns)],
              series: text(columns),
              decimals: pick([null, 0, 9]),
            },
    }
    const patched = patchSnippetHeader(source, next)
    assert.deepEqual(metadataOf(patched), next, JSON.stringify({ source, next, patched }))
    // Lines that are not metadata, the SQL among them, are all still there, in order.
    const others = (value: string) =>
      value.split(/\r\n|\n|\r/).filter((line) => !/^\s*--\s*@(title|desc|param|chart)/.test(line))
    assert.deepEqual(others(patched).join("\n").trim(), others(source).join("\n").trim())
    assert.ok(patched.endsWith(source.slice(source.search(/SELECT|'open|é😀|$(?![\s\S])/))))
  }
})

test("a list of columns is read and written as on a chart line", () => {
  for (const [text, names] of [
    ["", []],
    [" revenue ", ["revenue"]],
    ['revenue ,"Total, net", "a ""b"""', ["revenue", "Total, net", 'a "b"']],
  ] as const) {
    assert.deepEqual(parseColumns(text), names)
    assert.deepEqual(parseColumns(names.map((name) => formatColumn(name)).join(", ")), names)
  }
  for (const text of ["a b", "a,", ",a", 'a "b"', "a=b", '"a']) {
    assert.equal(parseColumns(text), null, text)
  }
})
