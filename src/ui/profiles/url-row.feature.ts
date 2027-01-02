import type { App, Feature } from "../panel.ts"
import type { TemporaryProfile } from "../panels/profiles.state.ts"
import { temporaryRow } from "../profile-name.ts"
import { showProfiles } from "./saved.ts"

/** The connection of a workspace, as the temporary profile that leads to it. */
function profileOfWorkspace(app: App, id: number, name: string): TemporaryProfile | null {
  const found: TemporaryProfile[] = []
  app.everyWorkspace(({ id: one, state: { session } }) => {
    const { connection, password, options } = session
    if (one === id && connection !== null) {
      found.push({ name, server: { target: connection.target, password, options, warnings: [] } })
    }
  })
  return found[0] ?? null
}

/**
 * Gives a row to the connection that a URL opened while several are open, so that the user can go to
 * it, close it and save it. What the environment offers has one already.
 */
function followUrl(app: App): void {
  const { state } = app
  const { connections, profiles } = state
  const { items } = connections
  const { temporary, isFromUrl } = profiles
  if (!isFromUrl && (items.length <= 1 || temporary !== null)) {
    return
  }
  const open = items.length > 1 ? items.find(({ row }) => row === temporaryRow) : undefined
  // Its name changes with its database.
  if (open?.name === temporary?.name) {
    return
  }
  profiles.temporary = open === undefined ? null : profileOfWorkspace(app, open.id, open.name)
  profiles.isFromUrl = profiles.temporary !== null
  showProfiles(state, profiles.status, profiles.items)
}

/** Lists the connection from a URL in Profiles while several are open. */
export const urlRowFeature: Feature = { prepare: (_screen, app) => followUrl(app) }
