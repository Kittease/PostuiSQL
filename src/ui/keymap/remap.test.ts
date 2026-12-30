import assert from "node:assert/strict"
import { beforeEach, describe, test } from "node:test"
import { createKeyReader } from "tui"
import type { ConfigProblem, KeyOverride } from "../../core/index.ts"
import { type Binding, type Context, createKeymap, type Keymap, type Mode } from "./keymap.ts"
import { formatKeys } from "./keys.ts"
import { applyKeyOverrides } from "./remap.ts"

const file = "/work/shop/.postuisql/config.toml"

let keymap: Keymap
let ran: string[]

function add(id: string, ...bindings: Binding[]): void {
  keymap.register({ id, description: id, bindings, run: () => ran.push(id) })
}

function on(context: Context, keys: string, ...modes: Mode[]): Binding {
  return modes.length > 0 ? { context, keys, modes } : { context, keys }
}

beforeEach(() => {
  keymap = createKeymap()
  ran = []
  add("app.quit", on("global", "q"))
  add("grid.delete-row", on("component:grid", "dd"))
  add("grid.copy", on("component:grid", "y"), on("component:grid", "ctrl+c"))
  add("undo", on("component:grid", "u"), on("panel:changes", "u"))
})

function override(action: string, keys: string | string[], context: string | null = null) {
  return { context, action, keys: typeof keys === "string" ? [keys] : keys, file }
}

function apply(...overrides: KeyOverride[]): readonly ConfigProblem[] {
  return applyKeyOverrides(keymap, overrides, ["panel:changes", "panel:sql"])
}

/** The bindings in force of an action, as `context keys`. */
function keysOf(action: string): string[] {
  return keymap
    .bindings()
    .filter((binding) => binding.action === action)
    .map((binding) => `${binding.context} ${formatKeys(binding.chords)}`)
}

function press(bytes: string): string[] {
  ran = []
  for (const key of createKeyReader({ escapeDelay: 0 }).read(bytes)) {
    keymap.handle(key, "normal", { panel: "results", component: "grid" })
  }
  return ran
}

describe("overrides that apply", () => {
  test("x replaces dd, which no longer deletes", () => {
    assert.deepEqual(press("dd"), ["grid.delete-row"])
    assert.deepEqual(apply(override("grid.delete-row", "x")), [])
    assert.deepEqual(press("x"), ["grid.delete-row"])
    assert.deepEqual(press("dd"), [])
  })

  test("without overrides nothing changes", () => {
    const before = [...keymap.bindings()]
    assert.deepEqual(apply(), [])
    assert.deepEqual(keymap.bindings(), before)
  })

  test("a list replaces every default key, and an empty one removes them", () => {
    assert.deepEqual(apply(override("grid.copy", ["c", "Y"]), override("app.quit", [])), [])
    assert.deepEqual(keysOf("grid.copy"), ["component:grid c", "component:grid Y"])
    assert.deepEqual(keysOf("app.quit"), [])
  })

  test("without a context, the keys change wherever the action has some", () => {
    assert.deepEqual(apply(override("undo", "U")), [])
    assert.deepEqual(keysOf("undo"), ["component:grid U", "panel:changes U"])
  })

  test("with a context, the keys change only there, and win over those without one", () => {
    assert.deepEqual(apply(override("undo", "z", "panel:changes")), [])
    assert.deepEqual(keysOf("undo"), ["component:grid u", "panel:changes z"])
    assert.deepEqual(apply(override("undo", "U"), override("undo", [], "panel:changes")), [])
    assert.deepEqual(keysOf("undo"), ["component:grid U"])
  })

  test("an action can get keys in a context where it has none", () => {
    assert.deepEqual(apply(override("app.quit", "Q", "panel:sql")), [])
    assert.deepEqual(keysOf("app.quit"), ["global q", "panel:sql Q"])
  })

  test("two actions can exchange their keys", () => {
    assert.deepEqual(apply(override("grid.delete-row", "u"), override("undo", "dd")), [])
    assert.deepEqual(press("u"), ["grid.delete-row"])
    assert.deepEqual(press("dd"), ["undo"])
  })

  test("the keys of an unbound action are free", () => {
    assert.deepEqual(apply(override("grid.delete-row", "y"), override("grid.copy", [])), [])
    assert.deepEqual(press("y"), ["grid.delete-row"])
  })

  test("the same keys in another context are not a conflict", () => {
    assert.deepEqual(apply(override("grid.delete-row", "q")), [])
    assert.deepEqual(press("q"), ["grid.delete-row"])
  })

  test("the bindings stay in the order of the actions", () => {
    apply(override("app.quit", "Q"))
    assert.equal(keymap.bindings()[0]?.action, "app.quit")
  })
})

describe("modes", () => {
  const modesOf = (action: string) =>
    keymap.bindings().flatMap((binding) => (binding.action === action ? [...binding.modes] : []))

  test("the new keys apply in the modes of those they replace", () => {
    add("complete", on("component:editor", "tab", "insert"))
    assert.deepEqual(apply(override("complete", "ctrl+n")), [])
    assert.deepEqual(modesOf("complete"), ["insert"])
  })

  test("a printable key is left out of the modes where it is text", () => {
    add("leave", on("global", "escape", "insert", "visual"))
    assert.deepEqual(apply(override("leave", "v")), [])
    assert.deepEqual(modesOf("leave"), ["visual"])
  })

  test("a printable key is refused when it would always be text", () => {
    add("complete", on("component:editor", "tab", "insert"))
    const [problem] = apply(override("complete", "c"))
    assert.match(problem?.message ?? "", /printable keys are text/)
    assert.deepEqual(keysOf("complete"), ["component:editor tab"])
  })
})

describe("problems", () => {
  /** Applies one override and returns its message without what every message starts with. */
  function refused(wrong: KeyOverride, key: string): string {
    const before = [...keymap.bindings()]
    const problems = apply(wrong)
    assert.equal(problems.length, 1)
    const [problem] = problems
    assert.equal(problem?.file, file)
    assert.equal(problem?.key, key)
    assert.deepEqual(keymap.bindings(), before)
    const start = `${file}: ${key} is ignored. `
    assert.ok(problem?.message.startsWith(start), problem?.message)
    return problem?.message.slice(start.length) ?? ""
  }

  test("an unknown action", () => {
    assert.equal(
      refused(override("grid.delte-row", "x"), "keys.grid.delte-row"),
      'There is no action named "grid.delte-row". Check its spelling: docs/keys.md lists the actions.',
    )
  })

  test("an unknown context", () => {
    assert.equal(
      refused(override("undo", "x", "component:gird"), 'keys."component:gird".undo'),
      'There is no context named "component:gird". The contexts are global, panel:changes, panel:sql, component:grid.',
    )
  })

  test("keys that do not exist or could never run", () => {
    for (const [keys, reason] of [
      ["ctlr+x", /"ctlr\+x" is not a key/],
      ["2x", /a digit starts a count/],
      ["g escape", /Escape cancels a sequence/],
    ] as const) {
      assert.match(refused(override("undo", keys), "keys.undo"), reason)
    }
  })

  test("keys that already run another action in the same context", () => {
    assert.equal(
      refused(override("grid.delete-row", "y"), "keys.grid.delete-row"),
      'Cannot bind "y" to grid.delete-row in component:grid: these keys already run grid.copy. Choose other keys or unbind grid.copy first.',
    )
  })

  test("keys that are the start of others, or start with them", () => {
    assert.match(
      refused(override("undo", "d", "component:grid"), 'keys."component:grid".undo'),
      /they are the start of "dd", which runs grid\.delete-row/,
    )
    assert.match(
      refused(override("grid.delete-row", "yy"), "keys.grid.delete-row"),
      /they start with "y", which runs grid\.copy/,
    )
  })

  test("one wrong sequence leaves out the whole line", () => {
    refused(override("grid.delete-row", ["x", "y"]), "keys.grid.delete-row")
  })

  test("of two lines that want the same keys, the second is ignored", () => {
    const problems = apply(override("grid.delete-row", "x"), override("undo", "x"))
    assert.deepEqual(
      problems.map((problem) => problem.key),
      ["keys.undo"],
    )
    assert.deepEqual(press("x"), ["grid.delete-row"])
    assert.deepEqual(press("u"), ["undo"])
  })

  test("a line that took the keys of an ignored one is ignored too", () => {
    const problems = apply(override("grid.delete-row", "u"), override("undo", "y"))
    assert.deepEqual(
      problems.map((problem) => problem.key),
      ["keys.undo", "keys.grid.delete-row"],
    )
    assert.deepEqual(press("dd"), ["grid.delete-row"])
    assert.deepEqual(press("u"), ["undo"])
  })

  test("the other lines still apply", () => {
    assert.equal(apply(override("nothing", "x"), override("app.quit", "Q")).length, 1)
    assert.deepEqual(keysOf("app.quit"), ["global Q"])
  })

  test("an action without default keys needs a context", () => {
    add("grid.export")
    assert.match(refused(override("grid.export", "e"), "keys.grid.export"), /\[keys\.global\]/)
    assert.deepEqual(apply(override("grid.export", "e", "component:grid")), [])
    assert.deepEqual(press("e"), ["grid.export"])
  })
})
