// The connection that the environment or a `.env` file gives, offered after the saved profiles.
import { isAbsolute } from "node:path"
import {
  fileProfile,
  profileNameRule,
  profileOf,
  type Scope,
  type ScopedRef,
  serverTarget,
  visible,
} from "../../core/index.ts"
import { isFile } from "../../engines/index.ts"
import { notify } from "../actions.ts"
import type { FormNote } from "../components/dialog.ts"
import { goToItem } from "../components/list.ts"
import { nameForFile } from "../file-path.ts"
import type { App } from "../panel.ts"
import type { TemporaryProfile } from "../panels/profiles.state.ts"
import { connectToServer, describeTarget, switchDatabase } from "../session.ts"
import type { AppState } from "../state.ts"
import { draftOf, type ProfileDraft } from "./profile-form.ts"
import { currentTemporary } from "./saved.ts"

/** What was found for the interface when it opens without a profile nor a URL. */
export interface Offer {
  readonly temporary: TemporaryProfile | null
  /** Why there is none, as a sentence, or null. */
  readonly problem: string | null
}

/** Takes what was found. Call it as soon as the app starts, before the profiles are read. */
export function takeOffer({ state }: App, { temporary, problem }: Offer): void {
  state.profiles.temporary = temporary
  if (problem !== null) {
    notify(state, problem, "warning")
  }
}

/** Puts the cursor on the temporary profile, if there is one, and says where it leads. */
export function showTemporary(state: AppState): void {
  const { temporary, list } = state.profiles
  if (temporary === null) {
    return
  }
  // Its row is the last one.
  goToItem(list, list.items.length)
  notify(state, offerText(temporary))
}

function offerText({ name, server }: TemporaryProfile): string {
  return `${name} leads to ${visible(describeTarget(server.target))}. Open it to connect.`
}

/** Takes the message of the offer away once it was followed: what comes next must not wait behind it. */
export function forgetOffer(state: AppState, temporary: TemporaryProfile): void {
  const offer = offerText(temporary)
  state.notifications = state.notifications.filter(({ message }) => message !== offer)
}

/** Whether the app is connected to the temporary profile, on any database of its server. */
export function isConnectedToTemporary({ profile, profiles }: AppState): boolean {
  // Nothing else that is not saved can be open: there is no offer with a URL on the command line.
  return profiles.temporary !== null && profile !== null && profile.scope === null
}

/** Connects to the temporary profile, as `connectTo` does to a saved one. */
export async function connectToTemporary(app: App, temporary: TemporaryProfile): Promise<void> {
  const { state } = app
  const { server } = temporary
  forgetOffer(state, temporary)
  if (!isConnectedToTemporary(state)) {
    await connectToServer(app, server)
    return
  }
  const { database } = server.target
  if ((state.session.connection?.target.database ?? database) === database) {
    notify(state, `Already connected to ${state.profile?.name ?? ""}.`)
    return
  }
  await switchDatabase(app, database)
}

/** Whether the cursor is on the temporary profile, which no key can change. Says so. */
export function refuseTemporary({ state }: App): boolean {
  const temporary = currentTemporary(state)
  if (temporary === null) {
    return false
  }
  notify(
    state,
    `${temporary.name} is not a saved profile. Duplicate it to save it as one.`,
    "warning",
  )
  return true
}

/**
 * Fills the form of a new profile with the temporary one. Its password is not taken: the user is
 * asked for it, as for any profile, and can then save it in the keychain.
 */
export function draftOfTemporary(
  { profiles }: AppState,
  { server }: TemporaryProfile,
  scope: Scope,
): { readonly draft: ProfileDraft; readonly note: FormNote | null } {
  const { target, options } = server
  const { host, port, database, user, sslMode, readOnly, engine } = target
  if (engine !== undefined && isFile(target)) {
    const short = nameForFile(database)
    const isNew = profiles.items.every(({ name }) => name !== short)
    const ref: ScopedRef = { scope, name: isNew ? short : "" }
    return { draft: draftOf(fileProfile(ref, engine, database, readOnly)), note: null }
  }
  const isFree = profiles.items.every(({ name }) => name !== database)
  const name = isFree && profileNameRule(database) === null ? database : ""
  // A relative path starts from another directory in a profile.
  const certificate = target.sslRootCert
  const isKept = certificate === null || certificate === "system" || isAbsolute(certificate)
  const notes = isKept ? [] : ["Its sslrootcert was left out: write the whole path."]
  const left = [
    options.timeoutMs === undefined ? "" : "connect_timeout",
    options.serverOptions === undefined ? "" : "options",
  ].filter((option) => option !== "")
  if (left.length > 0) {
    notes.push(`A profile cannot keep ${left.join(", ")}.`)
  }
  const sslRootCert = isKept ? certificate : null
  const kept = serverTarget(
    { host, port, database, user, sslMode, sslRootCert, readOnly },
    engine ?? null,
    target.allowCleartextPassword === true,
    target.channelBinding ?? null,
    target.ssh ?? null,
  )
  return {
    draft: draftOf(profileOf({ scope, name }, kept)),
    note: notes.length === 0 ? null : { level: "warning", text: notes.join(" ") },
  }
}
