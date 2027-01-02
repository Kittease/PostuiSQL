// Creating, editing, duplicating and deleting profiles: the questions, the file, then the keychain.
import {
  type ActiveProfile,
  activeProfile,
  activeProfileOf,
  fileProfile,
  type Profile,
  profileWithName,
  type Scope,
  type ScopedRef,
  serverTarget,
  targetOf,
} from "../../core/index.ts"
import {
  defaultEngine,
  engineWithId,
  hasPassword,
  listOf,
  otherEngines,
} from "../../engines/index.ts"
import { notify } from "../actions.ts"
import { busy } from "../busy.ts"
import { confirm, type FormNote, select } from "../components/dialog.ts"
import type { App } from "../panel.ts"
import { profileRow } from "../profile-name.ts"
import { isConnectedTo, offerToSave, sentence } from "../session.ts"
import {
  askProfile,
  describeScope,
  draftOf,
  type ProfileDraft,
  profileOfDraft,
} from "./profile-form.ts"
import { currentProfile, currentTemporary, loadProfiles } from "./saved.ts"
import { draftOfTemporary, refuseTemporary } from "./temporary.ts"

/** Where a new profile is saved, unless the user chooses another place. */
function scopeOfNew({ state }: App): Scope {
  // A repository that has no profile yet is not a reason to create a directory in it.
  return state.profiles.items.some((profile) => profile.scope === "repo") ? "repo" : "user"
}

/** Asks for a new profile and saves it. */
export async function createProfile(app: App): Promise<void> {
  const draft = draftOf({
    scope: scopeOfNew(app),
    name: "",
    host: "localhost",
    port: defaultEngine().profile.defaultPort ?? 0,
    database: "",
    user: "",
    sslMode: "prefer",
    sslRootCert: null,
    readOnly: false,
  })
  await askAndSave(app, "New profile", draft, null)
}

/** What `createOtherProfile` does, with the names of the engines. */
export function describeOtherProfile(): string {
  return `create a profile of ${listOf(otherEngines().map(({ name }) => name))}`
}

/** Asks for a new profile of another engine than the one of `createProfile`, and saves it. */
export async function createOtherProfile(app: App): Promise<void> {
  const others = otherEngines()
  const [first] = others
  const id =
    others.length > 1
      ? await select(app, {
          title: "New profile",
          options: others.map(({ id: value, name: label }) => ({ value, label })),
        })
      : (first?.id ?? null)
  if (id === null) {
    return
  }
  const { name: engineName, profile: rules } = engineWithId(id)
  const ref: ScopedRef = { scope: scopeOfNew(app), name: "" }
  const { scope, name } = ref
  const profile: Profile =
    rules.files === null
      ? {
          scope,
          name,
          host: "localhost",
          port: rules.defaultPort ?? 0,
          database: "",
          user: "",
          sslMode: "prefer",
          sslRootCert: null,
          readOnly: false,
          engine: id,
        }
      : fileProfile(ref, id, "", false)
  await askAndSave(app, `New ${engineName} profile`, draftOf(profile), null)
}

/** Asks what to change in the profile under the cursor, and saves it. */
export async function editProfile(app: App): Promise<void> {
  if (refuseTemporary(app)) {
    return
  }
  const profile = currentProfile(app.state)
  if (profile !== null && !isConnecting(app, profile)) {
    await askAndSave(app, `Edit ${profile.name}`, draftOf(profile), profile)
  }
}

/**
 * Asks for a new profile that starts as a copy of the one under the cursor. It is also how the
 * temporary one is saved.
 */
export async function duplicateProfile(app: App): Promise<void> {
  const { state } = app
  const temporary = currentTemporary(state)
  if (temporary !== null) {
    const { draft, note } = draftOfTemporary(state, temporary, scopeOfNew(app))
    await askAndSave(app, `Save ${temporary.name}`, draft, null, note)
    return
  }
  const profile = currentProfile(state)
  if (profile === null) {
    return
  }
  const isFree = (name: string) => state.profiles.items.every((other) => other.name !== name)
  let name = `${profile.name}-copy`
  for (let number = 2; !isFree(name); number++) {
    name = `${profile.name}-copy-${number}`
  }
  await askAndSave(app, `Duplicate ${profile.name}`, draftOf(profile, name), null)
}

/** Deletes the profile under the cursor and, if the user agrees, its password. Asks first. */
export async function deleteProfile(app: App): Promise<void> {
  if (refuseTemporary(app)) {
    return
  }
  const { state, services } = app
  const profile = currentProfile(state)
  if (profile === null || isConnecting(app, profile)) {
    return
  }
  const { scope, name } = profile
  if (isConnectedTo(state, profile)) {
    notify(state, `${name} is connected. Disconnect before you delete it.`, "warning")
    return
  }
  const row = profileRow(scope, name)
  if (state.connections.items.some((other) => other.id !== app.id && other.row === row)) {
    notify(state, `${name} is open behind. Close it with x before you delete it.`, "warning")
    return
  }
  const place = describeScope(services.config.directories, scope)
  const accepted = await confirm(app, {
    title: `Delete ${name}`,
    message: `The profile ${name} will be removed from ${place}. Its database is not touched.`,
    yes: "Delete",
    danger: true,
  })
  if (!accepted) {
    return
  }
  const ref: ScopedRef = { scope, name }
  await services.config.profiles.remove(ref)
  await loadProfiles(app)
  notify(state, `The profile ${name} is deleted.`, "success")
  const target = targetOf(profile)
  if (hasPassword(target)) {
    await offerToForget(app, ref, target.engine)
  }
}

/** Whether a connection to that profile is opening, which must not change meanwhile. Says so. */
function isConnecting({ id, state }: App, { scope, name }: Profile): boolean {
  const row = profileRow(scope, name)
  const isBehind = state.connections.items.some((other) => other.id !== id && other.next === row)
  if (state.session.connecting !== name && !isBehind) {
    return false
  }
  notify(state, `PostuiSQL is connecting to ${name}. Wait for it to end, or cancel it.`, "warning")
  return true
}

/** Offers to delete the password of a profile that is gone, when the keychain has one. */
async function offerToForget(app: App, ref: ScopedRef, engine: string | undefined): Promise<void> {
  const { state, services } = app
  const { secrets } = services
  try {
    // Without a keychain, no password was ever saved.
    const { available } = await secrets.status(engine)
    if (!available || (await secrets.get(ref, engine)) === null) {
      return
    }
    const accepted = await confirm(app, {
      title: "Delete the password?",
      message: `The system keychain still has the password of ${ref.name}. A new profile with this name in the same place would use it.`,
      yes: "Delete",
      no: "Keep",
      danger: true,
    })
    if (accepted) {
      const label = "Deleting the password"
      await busy(app, { label, cancellable: false }, () => secrets.remove(ref, engine))
      notify(state, `The password of ${ref.name} is deleted from the system keychain.`, "success")
    }
  } catch (error) {
    notify(
      state,
      `The keychain may still have the password of ${ref.name}. ${sentence(error)}`,
      "error",
    )
  }
}

/**
 * Shows the form until the profile is saved or the user gives up. The form comes back with what was
 * typed when the user declines a warning or when the profile cannot be saved.
 *
 * @param saved the profile being edited, or null for a new one.
 * @param firstNote what to say above the fields the first time, or null.
 */
async function askAndSave(
  app: App,
  title: string,
  start: ProfileDraft,
  saved: Profile | null,
  firstNote: FormNote | null = null,
): Promise<void> {
  const from: ScopedRef | null = saved === null ? null : { scope: saved.scope, name: saved.name }
  let draft = start
  let note = firstNote
  for (;;) {
    const answer = await askProfile(app, { title, draft, saved: from, note })
    if (answer === null) {
      return
    }
    draft = answer
    note = null
    const profile = profileOfDraft(answer)
    try {
      if (!(await acceptsShadowing(app, profile, from))) {
        continue
      }
      await write(app, profile, from)
    } catch (error) {
      note = { level: "error", text: `The profile was not saved. ${sentence(error)}` }
      continue
    }
    await finish(app, profile, saved, answer.values.password ?? "")
    return
  }
}

/** Warns when the other scope has a profile of the same name. Returns whether to go on. */
async function acceptsShadowing(
  app: App,
  { scope, name }: Profile,
  from: ScopedRef | null,
): Promise<boolean> {
  if (from !== null && from.scope === scope && from.name === name) {
    return true
  }
  const { value } = await app.services.config.profiles.list()
  const hasTwin = value.some(
    (other) =>
      other.name === name &&
      other.scope !== scope &&
      // The profile being moved to this scope is not a second one.
      !(from !== null && other.scope === from.scope && other.name === from.name),
  )
  if (!hasTwin) {
    return true
  }
  const [other, hidden] =
    scope === "repo" ? ["Your home directory", "that one"] : ["The repository", "this one"]
  return confirm(app, {
    title: "Two profiles with the same name",
    message: `${other} already has a profile named ${name}. The one of the repository wins: a command such as postuisql query ${name} will not use ${hidden}. This list shows both.`,
    yes: "Save anyway",
    no: "Back to the form",
  })
}

/** Writes the profile in the file of its scope, in place of the one it was edited from. */
async function write(app: App, profile: Profile, from: ScopedRef | null): Promise<void> {
  const { profiles } = app.services.config
  if (from === null) {
    await profiles.create(profile)
    return
  }
  if (from.scope !== profile.scope) {
    await profiles.create(profile)
    try {
      await profiles.remove(from)
    } catch (error) {
      notify(
        app.state,
        `${from.name} is saved in its new place, and still in the previous one too. ${sentence(error)}`,
        "error",
      )
    }
    return
  }
  // The name last: until it changes, the password is still the one of the profile in the file.
  await profiles.save(profileWithName(profile, from.name))
  if (from.name !== profile.name) {
    await profiles.rename(from, profile.name)
  }
}

/** What the app is connected to, under the name and the scope that its profile now has. */
function renamed(profile: ActiveProfile, { scope, name }: ScopedRef): ActiveProfile {
  const { host, port, database, user, sslMode, sslRootCert, readOnly, engine } = profile
  const target = serverTarget(
    { host, port, database, user, sslMode, sslRootCert, readOnly },
    engine ?? null,
    profile.allowCleartextPassword === true,
    profile.channelBinding ?? null,
    profile.ssh ?? null,
  )
  return activeProfileOf(target, name, scope)
}

/** Shows the profile that was saved, then takes care of its password. */
async function finish(
  app: App,
  profile: Profile,
  saved: Profile | null,
  password: string,
): Promise<void> {
  const { state, services } = app
  const { scope, name } = profile
  const ref: ScopedRef = { scope, name }
  await loadProfiles(app, ref)
  const place = describeScope(services.config.directories, scope)
  let isOpen = false
  app.everyWorkspace(({ state: other }) => {
    if (saved !== null && isConnectedTo(other, saved)) {
      // The connection is still the one that was opened: only what it is called changes.
      other.profile = renamed(other.profile ?? activeProfile(saved), ref)
      isOpen = true
    }
  })
  if (isOpen) {
    notify(state, `${name} is saved. Connect again to use its new settings.`, "success")
  } else {
    notify(state, `${name} is saved in ${place}.`, "success")
  }
  const target = targetOf(profile)
  const keepsPassword = hasPassword(target)
  if (saved !== null && hasPassword(targetOf(saved))) {
    const from: ScopedRef = { scope: saved.scope, name: saved.name }
    if (!keepsPassword) {
      // A later profile with this name would use it.
      await offerToForget(app, from, targetOf(saved).engine)
    } else if (saved.scope !== scope || saved.name !== name) {
      await movePassword(app, from, ref, target.engine)
    }
  }
  if (password !== "" && keepsPassword) {
    // The user has just typed it: an offer declined for another one does not count.
    state.passwords.declined.delete(`${scope}/${name}`)
    await offerToSave(app, ref, password, target.engine)
  }
}

/** Files the password of a profile under its new name or scope. */
async function movePassword(
  app: App,
  from: ScopedRef,
  to: ScopedRef,
  engine: string | undefined,
): Promise<void> {
  const { secrets } = app.services
  try {
    if (!(await secrets.status(engine)).available) {
      return
    }
    await busy(app, { label: "Moving the password", cancellable: false }, async () => {
      const password = await secrets.get(from, engine)
      if (password !== null) {
        await secrets.set(to, password, engine)
        await secrets.remove(from, engine)
      }
    })
  } catch (error) {
    notify(
      app.state,
      `The password of ${to.name} is still under its previous name in the keychain. ${sentence(error)}`,
      "error",
    )
  }
}
