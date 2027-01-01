// The command that goes from one database of the server to another.
import { visible } from "../core/index.ts"
import { notify } from "./actions.ts"
import { busy } from "./busy.ts"
import type { Command } from "./command-line/registry.ts"
import { select } from "./components/dialog.ts"
import { engineOfSession } from "./engine.ts"
import type { App } from "./panel.ts"
import { isFree, switchDatabase, untilAborted } from "./session.ts"

/** The command that changes the database. */
export function databaseCommands(app: App): readonly Command[] {
  const engine = () => engineOfSession(app.state.session)
  /** Without other databases, a file has only one, and a server lists its own as schemas. */
  const isFile = () => engine().profile.files !== null
  return [
    {
      name: "db",
      argument: "[name]",
      description: "go to another database of the server",
      offered: () =>
        engine().capabilities.databases
          ? null
          : {
              argument: null,
              description: `not for ${engine().name}: ${isFile() ? "use another profile" : "see the Schema panel"}`,
            },
      run: (argument) => {
        const { capabilities, name } = engine()
        if (!capabilities.databases) {
          const message = isFile()
            ? `${name} has one database per connection. Open another profile.`
            : `One connection shows every database of ${name}: see the Schema panel.`
          notify(app.state, message, "warning")
          return
        }
        app.run(() => (argument === "" ? chooseDatabase(app) : switchDatabase(app, argument)))
      },
    },
  ]
}

/** Asks which database of the server to go to, and goes there. */
async function chooseDatabase(app: App): Promise<void> {
  const { state, services } = app
  const { connection } = state.session
  if (connection === null) {
    notify(state, "Not connected. Connect to a profile first.", "warning")
    return
  }
  if (!isFree(state)) {
    // The list would wait for the end of the statement.
    return
  }
  const names = await busy(app, { label: "Listing the databases" }, (signal) =>
    untilAborted(services.catalog.databases(connection), signal),
  )
  const { database, host, port } = connection.target
  const chosen = await select(app, {
    title: "Go to a database",
    message: `The databases of ${visible(host)}:${port}.`,
    options: names.map((name) => ({
      value: name,
      label: name === database ? `${visible(name)} (current)` : visible(name),
    })),
    value: database,
  })
  if (chosen === null) {
    return
  }
  if (connection.closed) {
    notify(state, "The connection changed meanwhile. Type :db again.", "warning")
    return
  }
  await switchDatabase(app, chosen)
}
