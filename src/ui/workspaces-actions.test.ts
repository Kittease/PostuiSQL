// "Nothing written for one reaches another" in docs/spec.md: whatever an action does on a connection, it
// does it there, also when another one is on the screen by the time the server answers. The actions
// are those of the keymap, so a new one is covered without being added.
import assert from "node:assert/strict"
import { test } from "node:test"
import { openTwoConnections, type TwoConnections } from "../../test/helpers/two-connections.ts"
import { Gate } from "../core/fakes/gate.ts"
import { FakeClock, FakeConnection } from "../core/fakes/index.ts"
import { createSharedStates } from "../generated/states.ts"
import { focusPanel } from "./actions.ts"
import type { Action, Context } from "./keymap/keymap.ts"
import type { ActionSet, App } from "./panel.ts"
import { panelIds } from "./panel-ids.ts"
import { openReview } from "./review/review.ts"

/**
 * What the second connection may get from the first: what all of them share, the messages of the one
 * behind, and the settings that the app has in force.
 */
const given: ReadonlySet<string> = new Set([
  ...Object.keys(createSharedStates()),
  "notifications",
  "notified",
  "messages",
  "settings",
  "theme",
])

/** What drawing measures: the grid has a row less while a long message has its own. */
const measured: ReadonlySet<string> = new Set(["grid.page", "grid.cursorPlace"])

/** Writes all that the state of the connection `own` holds, one value a line, with where it is. */
function dump(state: App["state"], own: FakeConnection): readonly string[] {
  const lines: string[] = []
  const seen = new Set<object>()
  const write = (path: string, value: unknown): void => {
    if (typeof value === "function" || measured.has(path)) {
      return
    }
    if (typeof value !== "object" || value === null) {
      lines.push(`${path} = ${String(value)}`)
      return
    }
    if (value instanceof FakeConnection) {
      // Its database is that of the server: both connections see what is written there.
      const whose = value === own ? "its connection" : "that of another"
      lines.push(`${path} = ${whose}, closed: ${value.closed}`)
      return
    }
    if (seen.has(value) || value instanceof Gate || value instanceof FakeClock) {
      // Both are services: this test pauses a gate itself, and the clock has the timers of everybody.
      return
    }
    seen.add(value)
    const entries =
      value instanceof Map || value instanceof Set ? [...value.entries()] : Object.entries(value)
    lines.push(`${path} has ${entries.length}`)
    for (const [key, one] of entries) {
      write(`${path}.${String(key)}`, one)
    }
  }
  for (const [key, value] of Object.entries(state)) {
    if (!given.has(key)) {
      write(key, value)
    }
  }
  const { mode, pending, buffer } = state.editor.vim
  lines.push(`editor: ${mode} ${pending} ${JSON.stringify(buffer.cursor)} ${buffer.text}`)
  return lines
}

/** Keeps the connection of each call to the services that take one. */
function recordCalls({ ui }: TwoConnections): readonly unknown[] {
  const calls: unknown[] = []
  const names = ["open", "apply", "importRows", "databases", "snapshot", "refresh", "detail", "ddl"]
  for (const service of [ui.services.data, ui.services.catalog]) {
    for (const name of names) {
      const method: unknown = Reflect.get(service, name)
      if (typeof method === "function") {
        Reflect.set(service, name, (connection: unknown, ...rest: readonly unknown[]) => {
          calls.push(connection)
          return Reflect.apply(method, service, [connection, ...rest])
        })
      }
    }
  }
  return calls
}

/** Everything that can keep an answer waiting. */
function gatesOf({ ui }: TwoConnections) {
  const { connections, catalog, data, config, secrets, clipboard, files } = ui.services
  const { profiles, snippets, reports } = config
  return [
    ...[connections, catalog, data, profiles, snippets, reports, secrets, clipboard, files],
    ...connections.opened,
  ]
}

/** What the first connection is like when the keys of a context work. */
async function prepare({ ui, first }: TwoConnections, context: Context): Promise<void> {
  first.workspaces.show(first.id)
  ui.terminal.settle()
  // A row to delete, in a table that the other connection also shows.
  ui.press("d", "d")
  const panel = panelIds.find((id) => context === `panel:${id}`)
  if (panel !== undefined) {
    focusPanel(first.state, panel)
  }
  if (context === "component:editor") {
    focusPanel(first.state, "sql")
  }
  if (context.startsWith("component:review")) {
    openReview(first)
  }
  await ui.settle()
}

/** What came of an action of the first connection. */
interface Outcome {
  /** What it did to the second connection: nothing, or the action is wrong. */
  readonly problems: readonly string[]
  /** How many calls it made to a server. */
  readonly calls: number
}

/**
 * Runs an action on the first connection, shows the second one before any answer, then lets all of it
 * end. Questions are answered in the same way.
 */
async function runBehind(id: string, context: Context, extra?: ActionSet): Promise<Outcome> {
  const two = await openTwoConnections(80, 24, extra)
  const { ui, first, second } = two
  await prepare(two, context)
  const calls = recordCalls(two)
  const own: FakeConnection | undefined = ui.services.connections.opened[1]
  assert.ok(own !== undefined && second.state.session.connection === own)
  const sent = own.statements.length
  const problems: string[] = []

  const compare = (before: readonly string[], when: string) => {
    const after = dump(second.state, own)
    const [known, kept] = [new Set(before), new Set(after)]
    const changed = after.filter((line) => !known.has(line)).slice(0, 3)
    const gone = before.filter((line) => !kept.has(line)).slice(0, 3)
    for (const line of [...changed, ...gone]) {
      problems.push(`${id}, ${when}: ${line.slice(0, 200)}`)
    }
  }
  const step = async (act: () => void) => {
    first.workspaces.show(first.id)
    ui.terminal.settle()
    const gates = gatesOf(two)
    for (const gate of gates) {
      gate.pause()
    }
    const behind = dump(second.state, own)
    act()
    ui.terminal.settle()
    compare(behind, "at once")
    second.workspaces.show(second.id)
    ui.terminal.settle()
    const shown = dump(second.state, own)
    for (const gate of gates) {
      gate.resume()
    }
    await ui.settle()
    compare(shown, "once answered")
  }

  const action: Action | undefined = first.keymap.actions().find((one) => one.id === id)
  assert.ok(action !== undefined)
  await step(() => action.run({ count: 1, counted: false, mode: "normal", context }))
  for (let answers = 0; answers < 3 && first.state.dialogs.length > 0; answers++) {
    const key = first.state.dialogs[0]?.kind === "confirm" ? "y" : "enter"
    await step(() => ui.press(key))
  }

  if (calls.includes(own) || own.statements.length !== sent || own.closed) {
    problems.push(`${id} used the other connection`)
  }
  ui.app.detach()
  await ui.app.idle()
  return { problems, calls: calls.length }
}

/** The actions of the app, with a context where each works. */
async function actionsOfApp(): Promise<readonly (readonly [string, Context])[]> {
  const { ui, first } = await openTwoConnections()
  const all = first.keymap.actions()
  ui.app.detach()
  return all.map(({ id, bindings }) => [id, bindings[0]?.context ?? "global"])
}

test("every action stays on its connection, whichever is on the screen when it ends", async () => {
  const actions = await actionsOfApp()
  assert.ok(actions.length > 200, `${actions.length} actions`)
  const problems: string[] = []
  const calling: string[] = []
  for (const [id, context] of actions) {
    const outcome = await runBehind(id, context)
    problems.push(...outcome.problems)
    if (outcome.calls > 0) {
      calling.push(id)
    }
  }
  assert.deepEqual(problems, [])
  // Without calls, this would prove nothing.
  for (const id of ["review.apply", "queue.review", "schema.refresh", "results.run-again"]) {
    assert.ok(calling.includes(id), `${id} is not among ${calling.join(", ")}`)
  }
})

/** An action that finds the app of the other connection, which none may do. */
function wrong(run: (other: App, own: App) => void): ActionSet {
  return (app) => [
    {
      id: "test.wrong",
      description: "use the other connection",
      bindings: [],
      run: () =>
        app.everyWorkspace((other) => {
          if (other.id !== app.id) {
            run(other, app)
          }
        }),
    },
  ]
}

test("an action that uses the app of the other connection is found", async () => {
  const wrongs: readonly ActionSet[] = [
    wrong(({ state }) => focusPanel(state, "schema")),
    wrong((other, own) => {
      other.state.session.connection = own.state.session.connection
    }),
    wrong((other, own) =>
      own.run(async () => {
        await own.services.catalog.databases(own.state.session.connection ?? assert.fail())
        other.state.queue.insert({ schema: "public", name: "orders" }, [])
      }),
    ),
    wrong((other, own) =>
      own.run(async () => {
        await own.services.catalog.databases(other.state.session.connection ?? assert.fail())
      }),
    ),
    wrong((other, own) =>
      own.run(async () => {
        await other.state.session.connection?.query("select 1")
      }),
    ),
  ]
  for (const [index, extra] of wrongs.entries()) {
    const { problems } = await runBehind("test.wrong", "global", extra)
    assert.ok(problems.length > 0, `the wrong action ${index + 1} was not found`)
  }
  const right = await runBehind(
    "test.wrong",
    "global",
    wrong(() => {}),
  )
  assert.deepEqual(right.problems, [])
})
