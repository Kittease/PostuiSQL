import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import { profileFormComponent } from "../profiles/profile-form.ts"
import {
  type FormField,
  type FormOptions,
  type FormValues,
  focusedField,
  form,
  openedDialog,
} from "./dialog.ts"
import type { FieldSuggestion } from "./form-suggestions.ts"

// Update the snapshots with:
// node --test --test-update-snapshots src/ui/components/form-suggestions.test.ts
const asText = { serializers: [(value: string) => value] }

const sizes = [
  [80, 24],
  [160, 50],
] as const

const plain = (value: string): FieldSuggestion => ({ value, detail: "" })

const types: readonly FieldSuggestion[] = [
  { value: "bigint", detail: "8 bytes" },
  { value: "date", detail: "" },
  { value: "daterange", detail: "" },
  { value: "integer", detail: "4 bytes" },
  { value: "text", detail: "any length" },
  { value: "timestamp", detail: "" },
  { value: "timestamptz", detail: "with a time zone" },
]

/** The columns of each table. */
const columnsOf = new Map([
  ["orders", ["id", "customer_id", "status"]],
  ["customers", ["id", "email"]],
])

const columnFields: readonly FormField[] = [
  { name: "name", label: "Name", required: true },
  { name: "type", label: "Type", required: true, suggest: () => types },
  { name: "null", label: "Can be NULL", kind: "toggle" },
  { name: "default", label: "Default" },
]

/** Opens a form, and keeps what it answers. `pending` until then. */
function open(
  ui: UiTest,
  fields: readonly FormField[],
  focus?: string,
  more: Partial<FormOptions> = {},
): () => FormValues | null | "pending" {
  let answer: FormValues | null | "pending" = "pending"
  ui.app.run(async () => {
    answer = await form(ui.app, { title: "Add a column", fields, focus, ...more })
  })
  ui.terminal.settle()
  return () => answer
}

const hints = (ui: UiTest) => ui.terminal.screen().at(-1)?.trim() ?? ""

function field(ui: UiTest) {
  const found = focusedField(openedDialog(ui.app.state))
  assert.ok(found !== null, ui.screen())
  return found
}

const listed = (ui: UiTest) => (field(ui).suggestions?.items ?? []).map(({ value }) => value)
const highlighted = (ui: UiTest) => field(ui).suggestions?.current?.value ?? null

for (const [columns, rows] of sizes) {
  describe(`at ${columns}x${rows}`, () => {
    test("what matches is listed below the field once something is typed", (t) => {
      const ui = openUiTest({ columns, rows })
      open(ui, columnFields, "type")
      assert.deepEqual(listed(ui), [])
      ui.terminal.type("T")
      // Those that start with it go first.
      assert.deepEqual(listed(ui), [
        "text",
        "timestamp",
        "timestamptz",
        "bigint",
        "date",
        "daterange",
        "integer",
      ])
      ui.terminal.type("i")
      assert.deepEqual(listed(ui), ["timestamp", "timestamptz"])
      assert.equal(highlighted(ui), null)
      const { cursor } = ui.terminal.frame
      const first = ui.terminal.find("│ timestamp ")
      assert.ok(cursor && first)
      assert.equal(first.y, cursor.y + 2)
      t.assert.snapshot(ui.screen(), asText)
    })

    test("the list is whole and readable for a field at the bottom", (t) => {
      const ui = openUiTest({ columns, rows })
      // More fields than the screen of 80x24 has rows.
      const fields = Array.from({ length: rows }, (_, index): FormField => {
        const name = `field ${index}`
        return index === rows - 1
          ? { name, label: "Type", suggest: () => types }
          : { name, label: name }
      })
      open(ui, fields, `field ${rows - 1}`)
      ui.press("ctrl+n")
      for (const { value, detail } of types) {
        assert.match(ui.screen(), new RegExp(`│ ${value} +${detail} +│`))
      }
      const { cursor } = ui.terminal.frame
      const last = ui.terminal.find("│ timestamptz ")
      assert.ok(cursor && last)
      // Above the field, which is not covered.
      assert.equal(last.y, cursor.y - 2)
      assert.match(ui.terminal.screen()[cursor.y] ?? "", /› Type /)
      assert.match(hints(ui), /^Tab take · Ctrl\+n Ctrl\+p choose · Esc close · /)
      t.assert.snapshot(ui.screen(), asText)
    })
  })
}

test("Ctrl+n and Ctrl+p go through the list, around both ends", () => {
  const ui = openUiTest()
  open(ui, columnFields, "type")
  ui.terminal.type("date")
  assert.deepEqual(listed(ui), ["date", "daterange"])
  for (const [key, expected] of [
    ["ctrl+n", "date"],
    ["ctrl+n", "daterange"],
    ["ctrl+n", "date"],
    ["ctrl+p", "daterange"],
    ["ctrl+p", "date"],
  ] as const) {
    ui.press(key)
    assert.equal(highlighted(ui), expected)
  }
  // The text is still the one that was typed.
  assert.equal(field(ui).value, "date")
  ui.terminal.type("r")
  assert.equal(highlighted(ui), null)
  ui.press("ctrl+p")
  assert.equal(highlighted(ui), "daterange")
})

test("Ctrl+n and Ctrl+p list everything in a field where nothing was typed", () => {
  for (const value of ["", "text", "numeric(10,2)"]) {
    const ui = openUiTest()
    const fields: readonly FormField[] = [
      { name: "type", label: "Type", value, suggest: () => types },
    ]
    open(ui, fields)
    assert.deepEqual(listed(ui), [])
    ui.press("ctrl+n")
    assert.equal(listed(ui).length, types.length)
    assert.equal(highlighted(ui), "bigint")
    ui.press("escape", "ctrl+p")
    assert.equal(highlighted(ui), "timestamptz")
    assert.equal(field(ui).value, value)
  }
})

test("Tab takes the highlighted one and goes to the next field", async () => {
  const ui = openUiTest()
  const answer = open(ui, columnFields, "type")
  ui.terminal.type("ti")
  ui.press("ctrl+n", "ctrl+n", "tab")
  assert.equal(field(ui).name, "null")
  assert.doesNotMatch(ui.screen(), /│ timestamp /)
  // The cursor is after the text it took, not where it was in the one that was typed.
  ui.press("shift+tab")
  assert.deepEqual(listed(ui), [])
  ui.terminal.type("(3)")
  assert.equal(field(ui).value, "timestamptz(3)")
  ui.press("shift+tab")
  ui.terminal.type("sent_at")
  ui.press("enter")
  await ui.settle()
  const values = answer()
  assert.ok(values !== null && values !== "pending")
  assert.equal(values.name, "sent_at")
  assert.equal(values.type, "timestamptz(3)")
})

test("Esc closes the list, then cancels the form, and Ctrl+c always cancels it", async () => {
  const ui = openUiTest()
  const answer = open(ui, columnFields, "type")
  ui.terminal.type("ti")
  ui.press("ctrl+n")
  assert.match(hints(ui), /Esc close/)
  ui.press("escape")
  await ui.settle()
  assert.deepEqual(listed(ui), [])
  assert.equal(field(ui).value, "ti")
  assert.equal(answer(), "pending")
  // It is asked for again, for the same text.
  ui.press("ctrl+n")
  assert.deepEqual(listed(ui), ["timestamp", "timestamptz"])
  ui.press("escape", "escape")
  await ui.settle()
  assert.equal(answer(), null)

  const again = open(ui, columnFields, "type")
  ui.press("ctrl+n", "ctrl+c")
  await ui.settle()
  assert.equal(again(), null)
})

describe("without a highlighted line", () => {
  test("Tab goes to the next field and keeps what was typed", () => {
    const ui = openUiTest()
    open(ui, columnFields, "type")
    ui.terminal.type("ti")
    assert.match(hints(ui), /Tab next field/)
    assert.doesNotMatch(hints(ui), /take|close/)
    ui.press("tab")
    assert.equal(field(ui).name, "null")
    ui.press("shift+tab")
    assert.equal(field(ui).value, "ti")
  })

  test("Esc cancels the form, while the list is open too", async () => {
    const ui = openUiTest()
    const answer = open(ui, columnFields, "type")
    ui.terminal.type("ti")
    assert.equal(listed(ui).length, 2)
    ui.press("escape")
    await ui.settle()
    assert.equal(answer(), null)
  })
})

test("any other text can be typed and accepted", async () => {
  for (const text of ["numeric(10,2)", "TI", "public.order_status", "漢字"]) {
    const ui = openUiTest()
    const answer = open(ui, columnFields, "name")
    ui.terminal.type("a")
    ui.press("tab")
    ui.terminal.type(text)
    ui.press("enter")
    await ui.settle()
    const values = answer()
    assert.ok(values !== null && values !== "pending", text)
    assert.equal(values.type, text)
  }
})

test("Enter takes the highlighted one too, and accepts the form", async () => {
  const ui = openUiTest()
  const answer = open(ui, columnFields, "name")
  ui.terminal.type("a")
  ui.press("tab")
  ui.terminal.type("ti")
  ui.press("ctrl+n", "enter")
  await ui.settle()
  const values = answer()
  assert.ok(values !== null && values !== "pending")
  assert.equal(values.type, "timestamp")
})

test("what is written in full is not suggested", () => {
  const ui = openUiTest()
  open(ui, columnFields, "type")
  ui.terminal.type("bigin")
  assert.deepEqual(listed(ui), ["bigint"])
  ui.terminal.type("t")
  assert.deepEqual(listed(ui), [])
  // In another case, it is not the same text.
  ui.press("ctrl+u")
  ui.terminal.type("BIGINT")
  assert.deepEqual(listed(ui), ["bigint"])
})

test("the suggestions can depend on the other fields", () => {
  const ui = openUiTest()
  const fields: readonly FormField[] = [
    { name: "table", label: "Table", suggest: () => [...columnsOf.keys()].map(plain) },
    {
      name: "column",
      label: "Column",
      suggest: (values) => (columnsOf.get(values.table ?? "") ?? []).map(plain),
    },
  ]
  open(ui, fields)
  ui.press("tab", "ctrl+n")
  assert.deepEqual(listed(ui), [])
  ui.press("shift+tab", "ctrl+n", "tab", "ctrl+n")
  assert.deepEqual(listed(ui), ["id", "customer_id", "status"])
  ui.press("shift+tab", "ctrl+p", "tab", "ctrl+n")
  assert.deepEqual(listed(ui), ["id", "email"])
})

test("what is wrong with the field is not covered, until something is typed", async () => {
  const ui = openUiTest()
  const answer = open(ui, [{ name: "type", label: "Type", required: true, suggest: () => types }])
  ui.terminal.type("x")
  ui.press("backspace")
  assert.equal(listed(ui).length, types.length)
  ui.press("enter")
  await ui.settle()
  assert.equal(answer(), "pending")
  assert.deepEqual(listed(ui), [])
  assert.match(ui.screen(), /This cannot be empty\./)
  ui.terminal.type("b")
  assert.doesNotMatch(ui.screen(), /This cannot be empty\./)
  assert.deepEqual(listed(ui), ["bigint"])
})

test("hundreds of names with strange characters are listed on one line each", () => {
  const ui = openUiTest()
  const many = Array.from({ length: 900 }, (_, index) => plain(`table ${index}\n\x1b[31m漢字`))
  open(ui, [{ name: "table", label: "Table", suggest: () => many }])
  ui.press("ctrl+p")
  assert.match(ui.screen(), /│ table 899\\n\\x1b\[31m漢字 +│/)
  assert.match(ui.screen(), /─ 900 of 900 ─╯/)
})

test("the keys of the form that it is in still work", async () => {
  const ui = openUiTest()
  let checks = 0
  open(ui, columnFields, "type", {
    component: profileFormComponent,
    check: {
      label: "Checking",
      needs: [],
      run: async () => {
        checks++
        return { level: "success", text: "It works." }
      },
    },
  })
  ui.terminal.type("ti")
  ui.press("ctrl+t")
  await new Promise<void>((resolve) => setImmediate(resolve))
  ui.terminal.settle()
  assert.equal(checks, 1)
  // The list is closed: it would cover what the form says.
  assert.match(ui.screen(), /│ It works\. +│/)
  assert.deepEqual(listed(ui), [])
  ui.press("ctrl+n")
  assert.equal(highlighted(ui), "timestamp")
})

test("only the field of a text has suggestions", () => {
  const ui = openUiTest()
  open(ui, [
    { name: "password", label: "Password", kind: "password", suggest: () => types },
    { name: "name", label: "Name" },
  ])
  for (let index = 0; index < 2; index++) {
    assert.equal(field(ui).suggestions, null)
    ui.press("ctrl+n", "ctrl+p")
    assert.doesNotMatch(ui.screen(), /bigint/)
    assert.doesNotMatch(hints(ui), /choose/)
    ui.press("tab")
  }
})
