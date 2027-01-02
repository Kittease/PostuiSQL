// The command that goes to a connection, or opens it.
import { notify } from "../actions.ts"
import type { Command } from "../command-line/registry.ts"
import { select } from "../components/dialog.ts"
import type { ConnectionMark, OpenConnection } from "../connections.state.ts"
import type { App } from "../panel.ts"
import { profileRow } from "../profile-name.ts"
import { openBeside } from "./open.ts"

/** After `:db`. */
export const order = 101

/** What a connection is up to, in words. */
function describeMark(mark: ConnectionMark, queued: number): string {
  switch (mark) {
    case "question":
      return "waits for an answer"
    case "running":
      return "running"
    case "transaction":
      return "transaction open"
    case "queued":
      return `${queued} queued`
  }
}

/** A connection in the list: `2  shop-prod RO · running · audit.events`. */
function describe(connection: OpenConnection, at: number): string {
  const { name, readOnly, isShown, mark, queued, open } = connection
  const parts = [`${at + 1}  ${name}${readOnly ? " RO" : ""}${isShown ? " (on the screen)" : ""}`]
  if (mark !== null) {
    parts.push(describeMark(mark, queued))
  }
  if (open !== null && !isShown) {
    parts.push(open)
  }
  return parts.join(" · ")
}

/** Asks which of the open connections to go to, and goes there. */
async function choose(app: App): Promise<void> {
  const { state, workspaces } = app
  const { items } = state.connections
  if (items.length === 0) {
    notify(state, "No connection is open. Open a profile first.")
    return
  }
  const chosen = await select(app, {
    title: "Go to a connection",
    options: items.map((item, at) => ({ value: String(item.id), label: describe(item, at) })),
    value: String(app.id),
  })
  if (chosen !== null) {
    workspaces.show(Number(chosen))
  }
}

/** Goes to the connection of that name, or else opens the profile, that of the repository first. */
function goTo(app: App, name: string): void {
  const { state, workspaces } = app
  const open = state.connections.items.find((one) => one.name === name)
  if (open !== undefined && open.id !== app.id) {
    workspaces.show(open.id)
    return
  }
  const { items } = state.profiles.list
  const own = profileRow("repo", name)
  const item = items.find(({ id }) => id === own) ?? items.find(({ label }) => label === name)
  if (item === undefined) {
    notify(state, `There is no profile "${name}". The Profiles panel lists them.`, "error")
  } else {
    openBeside(app, item)
  }
}

/** `:connect`, from any panel. */
export function connectionsCommands(app: App): readonly Command[] {
  return [
    {
      name: "connect",
      argument: "[name]",
      description: "go to a connection, or open one beside",
      run: (argument) => {
        if (argument === "") {
          app.run(() => choose(app))
        } else {
          goTo(app, argument)
        }
      },
    },
  ]
}
