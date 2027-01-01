import assert from "node:assert/strict"
import { beforeEach, describe, test } from "node:test"
import { createKeyReader } from "tui"
import {
  type Binding,
  type Context,
  contextsOf,
  createKeymap,
  type Focus,
  type Keymap,
  type KeyResult,
  type Mode,
} from "./keymap.ts"
import { formatKeys } from "./keys.ts"

const esc = "\x1b"
const ctrlW = "\x17"

let keymap: Keymap
/** The actions that ran, with their count when one was typed: `down`, `down 5`. */
let ran: string[]
let mode: Mode
let focus: Focus

beforeEach(() => {
  keymap = createKeymap()
  ran = []
  mode = "normal"
  focus = {}
})

/** Registers an action that records its runs. */
function add(id: string, ...bindings: Binding[]): void {
  keymap.register({
    id,
    description: `Do ${id}`,
    bindings,
    run: ({ count, counted }) => {
      ran.push(counted ? `${id} ${count}` : id)
    },
  })
}

function on(context: Context, keys: string, ...modes: Mode[]): Binding {
  return modes.length > 0 ? { context, keys, modes } : { context, keys }
}

/** Sends the bytes of some keys and returns what became of each. */
function press(bytes: string): KeyResult[] {
  return createKeyReader({ escapeDelay: 0 })
    .read(bytes)
    .map((key) => keymap.handle(key, mode, focus))
}

function types(bytes: string): string[] {
  return press(bytes).map((result) => result.type)
}

describe("counts", () => {
  beforeEach(() => {
    add("down", on("global", "j"))
    add("line-start", on("global", "0"))
    add("top", on("global", "gg"))
  })

  test("5j runs the action once with a count of 5", () => {
    assert.deepEqual(press("5j"), [{ type: "pending" }, { type: "handled", action: "down" }])
    assert.deepEqual(ran, ["down 5"])
  })

  test("without digits the count is 1 and is not marked as typed", () => {
    const seen: unknown[] = []
    keymap.register({
      id: "bottom",
      description: "Go to the last row",
      bindings: [on("panel:results", "G")],
      run: (invocation) => seen.push(invocation),
    })
    focus = { panel: "results" }
    press("G1G")
    assert.deepEqual(seen, [
      { count: 1, counted: false, mode: "normal", context: "panel:results" },
      { count: 1, counted: true, mode: "normal", context: "panel:results" },
    ])
  })

  test("0 is a motion when no count is pending and a digit otherwise", () => {
    press("0")
    press("10j")
    press("0")
    assert.deepEqual(ran, ["line-start", "down 10", "line-start"])
  })

  test("a count applies to a sequence and is used once", () => {
    press("12ggj")
    assert.deepEqual(ran, ["top 12", "down"])
  })

  test("a very long count is capped", () => {
    press(`${"9".repeat(400)}j`)
    assert.deepEqual(ran, ["down 999999999"])
  })

  test("digits are counts in visual mode too", () => {
    add("extend", on("global", "j", "visual"))
    mode = "visual"
    press("3j")
    assert.deepEqual(ran, ["extend 3"])
  })
})

describe("counts inside a sequence", () => {
  beforeEach(() => {
    add("panel.widen", on("global", "ctrl+w >"))
    add("top", on("global", "gg"))
    add("profiles", on("global", "g1"))
  })

  test("ctrl+w 10 > runs the action once with a count of 10", () => {
    assert.deepEqual(press(`${ctrlW}10>`), [
      { type: "pending" },
      { type: "pending" },
      { type: "pending" },
      { type: "handled", action: "panel.widen" },
    ])
    press(`${ctrlW}>`)
    assert.deepEqual(ran, ["panel.widen 10", "panel.widen"])
  })

  test("it multiplies the count typed before, under the same maximum", () => {
    press(`2${ctrlW}5>`)
    press(`999999999${ctrlW}999999999>`)
    press(`${ctrlW}${"9".repeat(400)}>`)
    assert.deepEqual(ran, ["panel.widen 10", "panel.widen 999999999", "panel.widen 999999999"])
  })

  test("a digit that a binding goes on with is a key", () => {
    press("g1")
    press("3g1")
    press("g2g")
    assert.deepEqual(ran, ["profiles", "profiles 3", "top 2"])
  })

  test("such a digit is a part of a count that is started", () => {
    press("g21g")
    assert.deepEqual(ran, ["top 21"])
  })

  test("a digit is a key too when the binding is in a context around", () => {
    add("list.top", on("panel:schema", "gg"))
    focus = { panel: "schema" }
    press("g1g2g")
    assert.deepEqual(ran, ["profiles", "list.top 2"])
  })

  test("a digit is a key too when its binding does not work here", () => {
    add("close", on("component:dialog", "q"))
    add("dialog.top", on("component:dialog", "gg"))
    focus = { component: "dialog", modal: true }
    assert.deepEqual(press("g1q"), [
      { type: "pending" },
      { type: "unhandled", keys: "g1" },
      { type: "handled", action: "close" },
    ])
    assert.deepEqual(ran, ["close"])
  })

  test("0 starts no count: it is a key, bound or not", () => {
    assert.deepEqual(press(`${ctrlW}0`), [
      { type: "pending" },
      { type: "unhandled", keys: "ctrl+w 0" },
    ])
    assert.deepEqual(press(`2${ctrlW}0`).at(-1), { type: "unhandled", keys: "2 ctrl+w 0" })
    assert.equal(keymap.pending(), "")
    add("reset", on("global", "ctrl+w 0"))
    press(`${ctrlW}0${ctrlW}20>`)
    assert.deepEqual(ran, ["reset", "panel.widen 20"])
  })

  test("the pending keys are shown in the order typed", () => {
    const shown = ["2", ctrlW, "1", "0", ">", "2", "g", "5", "z"].map((bytes) => {
      press(bytes)
      return keymap.pending()
    })
    assert.deepEqual(shown, [
      "2",
      "2 ctrl+w",
      "2 ctrl+w 1",
      "2 ctrl+w 10",
      "",
      "2",
      "2g",
      "2g5",
      "",
    ])
    press(`${ctrlW}10`)
    assert.equal(keymap.pending(), "ctrl+w 10")
  })

  test("Escape and an unknown key drop everything", () => {
    assert.deepEqual(types(`${ctrlW}1`), ["pending", "pending"])
    assert.deepEqual(types(esc), ["cancelled"])
    assert.equal(keymap.pending(), "")
    assert.deepEqual(press(`${ctrlW}10z`).at(-1), { type: "unhandled", keys: "ctrl+w 10 z" })
    press(`${ctrlW}>`)
    assert.deepEqual(ran, ["panel.widen"])
  })

  test("a digit is no count in insert and command modes", () => {
    add("complete", on("global", "ctrl+w n", "insert", "command"))
    for (const typing of ["insert", "command"] as const) {
      mode = typing
      assert.deepEqual(press(`${ctrlW}1`).at(-1), { type: "unhandled", keys: "ctrl+w 1" })
      assert.deepEqual(types("1"), ["passthrough"])
    }
  })
})

describe("sequences", () => {
  beforeEach(() => {
    add("top", on("global", "gg"))
    add("profiles", on("global", "g1"))
    add("delete", on("global", "dd"))
    add("left", on("global", "ctrl+w h"))
  })

  test("gg and g1 resolve differently", () => {
    press("ggg1")
    assert.deepEqual(ran, ["top", "profiles"])
  })

  test("dd and ctrl+w h run their action", () => {
    press(`dd${ctrlW}h`)
    assert.deepEqual(ran, ["delete", "left"])
  })

  test("pending keys are shown until the sequence ends", () => {
    const shown = ["1", "2", "g", "g", ctrlW, "h"].map((bytes) => {
      press(bytes)
      return keymap.pending()
    })
    assert.deepEqual(shown, ["1", "12", "12g", "", "ctrl+w", ""])
  })

  test("a count stands apart from a key with a name", () => {
    press(`5${ctrlW}`)
    assert.equal(keymap.pending(), "5 ctrl+w")
  })

  test("a sequence that matches nothing is dropped and reported", () => {
    assert.deepEqual(press("5gz"), [
      { type: "pending" },
      { type: "pending" },
      { type: "unhandled", keys: "5gz" },
    ])
    assert.equal(keymap.pending(), "")
    press("gg")
    assert.deepEqual(ran, ["top"])
  })

  test("a single key that matches nothing is reported", () => {
    assert.deepEqual(press("z"), [{ type: "unhandled", keys: "z" }])
  })

  test("Escape cancels a count or a sequence without running its own binding", () => {
    add("close", on("global", "escape"))
    assert.deepEqual([types("5"), types(esc)], [["pending"], ["cancelled"]])
    assert.deepEqual([types("g"), types(esc)], [["pending"], ["cancelled"]])
    assert.equal(keymap.pending(), "")
    assert.deepEqual(ran, [])
    press(esc)
    assert.deepEqual(ran, ["close"])
  })

  test("a released key, a paste and the mouse leave the pending keys alone", () => {
    press("g")
    assert.deepEqual(types("\x1b[103;1:3u\x1b[200~dd\x1b[201~\x1b[<0;3;4M"), [
      "passthrough",
      "passthrough",
      "passthrough",
    ])
    press("g")
    assert.deepEqual(ran, ["top"])
  })

  test("pending keys are dropped when the focus or the mode changes", () => {
    press("5g")
    focus = { panel: "results" }
    assert.deepEqual(types("g"), ["pending"])
    mode = "visual"
    assert.deepEqual(types("g"), ["unhandled"])
    assert.deepEqual(ran, [])
  })

  test("reset drops the pending keys", () => {
    press("5g")
    keymap.reset()
    assert.equal(keymap.pending(), "")
    press("dd")
    assert.deepEqual(ran, ["delete"])
  })

  test("an action can use the keymap while it runs", () => {
    keymap.register({
      id: "show-pending",
      description: "Record the pending keys",
      bindings: [on("global", "x")],
      run: () => ran.push(`pending "${keymap.pending()}"`),
    })
    press("5x")
    assert.deepEqual(ran, ['pending ""'])
  })
})

describe("contexts", () => {
  beforeEach(() => {
    add("everywhere", on("global", "x"))
    add("in-panel", on("panel:results", "x"))
    add("in-grid", on("component:grid", "x"))
  })

  test("the component wins over the panel, and the panel over the global bindings", () => {
    for (const next of [
      { panel: "results", component: "grid" },
      { panel: "results", component: "chart" },
      { panel: "results" },
      { panel: "schema" },
      {},
    ]) {
      focus = next
      press("x")
    }
    assert.deepEqual(ran, ["in-grid", "in-panel", "in-panel", "everywhere", "everywhere"])
  })

  test("contexts can share the start of their sequences", () => {
    add("profiles", on("global", "g1"))
    add("follow", on("component:grid", "gd"))
    focus = { panel: "results", component: "grid" }
    press("gdg1")
    assert.deepEqual(ran, ["follow", "profiles"])
  })

  test("a sequence in an inner context wins over a complete match in an outer one", () => {
    add("global-g", on("global", "g"))
    add("follow", on("component:grid", "gd"))
    focus = { component: "grid" }
    press("gd")
    focus = {}
    press("g")
    assert.deepEqual(ran, ["follow", "global-g"])
  })
})

describe("an action that yields", () => {
  let useful = false

  beforeEach(() => {
    useful = false
    keymap.register({
      id: "next-match",
      description: "Do next-match",
      bindings: [on("component:list", "n")],
      yields: () => !useful,
      run: () => ran.push("next-match"),
    })
    focus = { panel: "profiles", component: "list" }
  })

  const reached = () => keymap.reachable(mode, focus).map(({ action }) => action)

  test("leaves its keys to the contexts around while it has no use for them", () => {
    add("new", on("panel:profiles", "n"))
    press("n")
    assert.deepEqual(ran, ["new"])
    assert.deepEqual(reached(), ["new"])
    useful = true
    press("n")
    assert.deepEqual(ran, ["new", "next-match"])
    assert.deepEqual(reached(), ["next-match"])
  })

  test("runs all the same when nothing around is bound to them", () => {
    add("new", on("panel:queries", "n"))
    add("other", on("global", "n", "visual"))
    press("n")
    assert.deepEqual(ran, ["next-match"])
    assert.deepEqual(reached(), ["next-match"])
  })
})

test("the component wins over what it is in, which wins over the panel", () => {
  add("list", on("component:list", "a"))
  add("tab", on("component:structure", "a"), on("component:structure", "b"))
  add("panel", on("panel:results", "b"), on("panel:results", "c"))
  focus = { panel: "results", component: "list", around: "structure" }
  press("abc")
  assert.deepEqual(ran, ["list", "tab", "panel"])
})

describe("a modal component", () => {
  beforeEach(() => {
    add("quit", on("global", "q"))
    add("zoom", on("panel:results", "z"))
    add("close", on("component:help", "escape"))
    focus = { panel: "results", component: "help", modal: true }
  })

  test("keeps every key from the panel and the global bindings", () => {
    assert.deepEqual(types("qz\x1b"), ["unhandled", "unhandled", "handled"])
    assert.deepEqual(ran, ["close"])
  })

  test("drops the keys that were pending before it opened", () => {
    add("top", on("global", "gg"))
    focus = { panel: "results", component: "help" }
    press("g")
    focus = { panel: "results", component: "help", modal: true }
    assert.deepEqual(press("g"), [{ type: "unhandled", keys: "g" }])
  })
})

describe("reachable", () => {
  const reachable = () => keymap.reachable(mode, focus).map((binding) => binding.action)

  test("lists the bindings of the focus and the mode, from the innermost context out", () => {
    add("quit", on("global", "q"))
    add("open", on("panel:schema", "enter"))
    add("edit", on("component:grid", "i"))
    add("leave", on("global", "escape", "insert"))
    focus = { panel: "schema", component: "grid" }
    assert.deepEqual(reachable(), ["edit", "open", "quit"])
    focus = { panel: "results" }
    assert.deepEqual(reachable(), ["quit"])
    mode = "insert"
    assert.deepEqual(reachable(), ["leave"])
  })

  test("leaves out the keys that an inner context takes", () => {
    add("quit", on("global", "q"))
    add("word", on("global", "gg"))
    add("panel-1", on("global", "g1"))
    add("delete", on("global", "d"))
    add("record", on("component:grid", "q"))
    add("top", on("component:grid", "gg"))
    add("delete-row", on("component:grid", "dd"))
    focus = { component: "grid" }
    assert.deepEqual(reachable(), ["record", "top", "delete-row", "panel-1"])
  })

  test("goes on to what is around a modal component, and no further", () => {
    assert.deepEqual(
      contextsOf({ panel: "results", component: "list", around: "select", modal: true }),
      ["component:list", "component:select"],
    )
  })

  test("goes on to what is outside of what is around", () => {
    assert.deepEqual(
      contextsOf({ component: "list", around: "form", outside: "profile-form", modal: true }),
      ["component:list", "component:form", "component:profile-form"],
    )
  })

  test("stops at a modal component", () => {
    add("quit", on("global", "q"))
    add("close", on("component:help", "escape"))
    focus = { component: "help", modal: true }
    assert.deepEqual(reachable(), ["close"])
  })
})

describe("insert and command modes", () => {
  beforeEach(() => {
    add("down", on("global", "j"))
    add("leave", on("global", "escape", "insert", "command"))
    add("complete", on("component:editor", "ctrl+x o", "insert"))
    focus = { panel: "sql", component: "editor" }
  })

  for (const typing of ["insert", "command"] as const) {
    test(`printable keys pass through in ${typing} mode, digits and spaces included`, () => {
      mode = typing
      assert.deepEqual(types("j5 0é"), Array(5).fill("passthrough"))
      assert.deepEqual(ran, [])
      assert.equal(keymap.pending(), "")
    })
  }

  test("editing keys and pastes that are not bound pass through", () => {
    mode = "insert"
    assert.deepEqual(types("\r\x7f\x1b[A\x1b[200~a\x1b[201~"), Array(4).fill("passthrough"))
  })

  test("bound keys run, and only in their own modes", () => {
    mode = "insert"
    press(esc)
    mode = "normal"
    assert.deepEqual(types(esc), ["unhandled"])
    assert.deepEqual(ran, ["leave"])
  })

  test("a printable key can end a sequence that started with another key", () => {
    mode = "insert"
    press("\x18o")
    assert.deepEqual(ran, ["complete"])
    assert.deepEqual(press("\x18z").at(-1), { type: "unhandled", keys: "ctrl+x z" })
  })
})

describe("registration", () => {
  beforeEach(() => {
    add("top", on("panel:results", "gg"))
  })

  test("refuses a strict prefix of another binding, in either order", () => {
    assert.throws(() => add("go", on("panel:results", "g")), {
      message:
        'Cannot bind "g" to go in panel:results: they are the start of "gg", which runs top. Choose other keys or unbind top first.',
    })
    assert.throws(() => add("more", on("panel:results", "ggg")), /start with "gg", which runs top/)
  })

  test("refuses keys that are already bound", () => {
    assert.throws(() => add("first", on("panel:results", "g g")), /already run top/)
  })

  test("refuses a conflict between the bindings of one action", () => {
    assert.throws(() => add("twice", on("global", "z"), on("global", "zz")), /which runs twice/)
  })

  test("accepts the same keys in another context or another mode", () => {
    add("elsewhere", on("panel:schema", "g"))
    add("everywhere", on("global", "g"))
    add("visual", on("panel:results", "g", "visual"))
  })

  test("refuses modes that overlap in part", () => {
    add("extend", on("global", "j", "normal", "visual"))
    assert.throws(() => add("other", on("global", "j", "visual")), /already run extend/)
  })

  test("a refused action leaves nothing behind", () => {
    assert.throws(() => add("half", on("global", "x"), on("panel:results", "g")))
    assert.deepEqual(
      keymap.actions().map((action) => action.id),
      ["top"],
    )
    assert.deepEqual(types("x"), ["unhandled"])
    add("half", on("global", "x"))
  })

  test("refuses an id that is taken", () => {
    assert.throws(() => add("top"), /"top" already exists/)
  })

  test("refuses keys that could never run", () => {
    assert.throws(() => add("digit", on("global", "1")), /starts a count/)
    assert.throws(() => add("cancel", on("global", "g escape")), /Escape cancels/)
    assert.throws(() => add("typed", on("global", "jk", "insert")), /printable keys are text/)
    assert.throws(() => add("typed", on("global", "j", "normal", "command")), /printable keys/)
    assert.throws(() => add("empty", on("global", "")), /empty/)
  })
})

describe("rebinding", () => {
  beforeEach(() => {
    add("delete", on("component:grid", "dd"), on("panel:changes", "x"))
    focus = { panel: "changes", component: "grid" }
  })

  test("an action can move to other keys", () => {
    keymap.unbind("delete")
    keymap.bind("delete", on("component:grid", "D"))
    assert.deepEqual(types("ddxD"), ["unhandled", "unhandled", "unhandled", "handled"])
    assert.deepEqual(
      keymap.bindings().map(({ context, chords }) => [context, formatKeys(chords)]),
      [["component:grid", "D"]],
    )
  })

  test("the bindings keep the order of the actions", () => {
    add("quit", on("global", "q"))
    keymap.unbind("delete")
    keymap.bind("quit", on("global", "Q"))
    keymap.bind("delete", on("component:grid", "D"))
    keymap.bind("delete", on("component:grid", "x"))
    assert.deepEqual(
      keymap.bindings().map((binding) => formatKeys(binding.chords)),
      ["D", "x", "q", "Q"],
    )
  })

  test("unbind can keep the bindings of other contexts", () => {
    keymap.unbind("delete", "component:grid")
    assert.deepEqual(types("ddx"), ["unhandled", "unhandled", "handled"])
  })

  test("the defaults of an action stay readable", () => {
    keymap.unbind("delete")
    assert.deepEqual(
      keymap.actions()[0]?.bindings.map((binding) => binding.keys),
      ["dd", "x"],
    )
  })

  test("bind refuses a conflict and an unknown action", () => {
    assert.throws(() => keymap.bind("delete", on("component:grid", "d")), /start of "dd"/)
    assert.throws(() => keymap.bind("remove", on("global", "x")), /no action named "remove"/)
    assert.throws(() => keymap.unbind("remove"), /no action named "remove"/)
  })
})
