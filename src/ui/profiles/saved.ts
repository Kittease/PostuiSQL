// The saved profiles as the first panel lists them.
import type { Profile, ScopedRef } from "../../core/index.ts"
import { notify } from "../actions.ts"
import { currentItem, goToItem, type ListItem, setItems } from "../components/list.ts"
import type { App } from "../panel.ts"
import type { ProfilesState } from "../panels/profiles.state.ts"
import type { AppState } from "../state.ts"

function idOf(scope: string, name: string): string {
  return `${scope}/${name}`
}

/** The profile of an item of the list, or null when it is gone. */
export function profileOf({ profiles }: AppState, { id }: ListItem): Profile | null {
  return profiles.items.find(({ scope, name }) => idOf(scope, name) === id) ?? null
}

/** The profile under the cursor of the list, or null when there is none. */
export function currentProfile(state: AppState): Profile | null {
  const item = currentItem(state.profiles.list)
  return item === undefined ? null : profileOf(state, item)
}

function showProfiles(
  { profiles }: AppState,
  status: ProfilesState["status"],
  items: readonly Profile[],
): void {
  profiles.status = status
  profiles.items = items
  setItems(
    profiles.list,
    items.map(
      ({ scope, name }): ListItem => ({
        id: idOf(scope, name),
        label: name,
        kind: "item",
        depth: 0,
      }),
    ),
  )
}

/**
 * Reads the profiles again and shows them.
 *
 * @param goTo the profile to put the cursor on. Without it, the cursor stays where it is.
 */
export async function loadProfiles({ state, services }: App, goTo?: ScopedRef): Promise<void> {
  try {
    const { value, problems } = await services.config.profiles.list()
    showProfiles(state, "ready", value)
    const [problem] = problems
    if (problem !== undefined) {
      notify(state, problem.message, "warning")
    }
  } catch (error) {
    showProfiles(state, "failed", [])
    throw error
  }
  if (goTo !== undefined) {
    goToProfile(state, goTo)
  }
}

/** Puts the cursor on a profile. It stays where it is when the list does not have that one. */
export function goToProfile({ profiles }: AppState, wanted: ScopedRef): void {
  const { items, list } = profiles
  const at = items.findIndex(({ scope, name }) => scope === wanted.scope && name === wanted.name)
  if (at >= 0) {
    goToItem(list, at + 1)
  }
}
