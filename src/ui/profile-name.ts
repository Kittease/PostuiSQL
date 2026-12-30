// What the interface calls the connection it is on.
import { visible } from "../core/index.ts"
import type { AppState } from "./state.ts"

/**
 * The name of the profile in use, with the database when it is not that of the profile:
 * `shop-local`, or `shop-local/analytics`. Null without a profile.
 */
export function describeProfile({ profile, session }: AppState): string | null {
  const database = session.connection?.target.database
  return profile === null || database === undefined || database === profile.database
    ? (profile?.name ?? null)
    : `${profile.name}/${visible(database)}`
}
