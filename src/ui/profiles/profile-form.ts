// The form of a profile: its fields, what is wrong in them, and the profile they make.
import {
  type ConfigDirectories,
  channelBindings,
  defaultEngineId,
  type Engine,
  fileProfile,
  hasControlCharacter,
  isChannelBinding,
  isProfileHost,
  isSslMode,
  type Profile,
  type ProfileField,
  profileNameRule,
  profileOf,
  type Scope,
  type ScopedRef,
  serverTarget,
  sslModes,
  targetOf,
} from "../../core/index.ts"
import { engineWithId } from "../../engines/index.ts"
import {
  type FormField,
  type FormNote,
  type FormValues,
  form,
  type PastedFields,
} from "../components/dialog.ts"
import type { App } from "../panel.ts"
import { testConnection } from "../session.ts"
import { describeCertificate, type PastedUrl, readPastedUrl, readTypedUrl } from "./pasted-url.ts"

/** The component of the form, for the keys that only work there. */
export const profileFormComponent = "profile-form"

/** What the form holds. It is kept between two showings of the form. */
export interface ProfileDraft {
  /** What is in the fields, the password included. */
  readonly values: FormValues
  /** The `sslrootcert` of the profile, which has no field. */
  readonly certificate: string | null
  /** The id of the engine of the profile, which has no field. */
  readonly engine: string
  /** The SSH server of the profile, which has no field yet, or null. */
  readonly ssh: string | null
}

/** What to ask with the form. */
export interface ProfileFormOptions {
  readonly title: string
  readonly draft: ProfileDraft
  /** The profile being edited, as it is saved, or null for a new one. */
  readonly saved: ScopedRef | null
  /** Why the form is there again, or null. */
  readonly note: FormNote | null
}

/** Fills the form with a profile, under its name or another one. There is no password in it. */
export function draftOf(profile: Profile, name: string = profile.name): ProfileDraft {
  const values: Record<string, string> = {}
  values.name = name
  values.host = profile.host
  values.port = String(profile.port)
  values.database = profile.database
  values.path = profile.database
  values.user = profile.user
  values.password = ""
  values.sslMode = profile.sslMode
  values.channelBinding = profile.channelBinding ?? channelBindings[0]
  values.allowCleartextPassword = String(profile.allowCleartextPassword === true)
  values.readOnly = String(profile.readOnly)
  values.scope = profile.scope
  return {
    values,
    certificate: profile.sslRootCert,
    engine: profile.engine ?? defaultEngineId,
    ssh: profile.ssh ?? null,
  }
}

/** The profile that the fields make. Their values must be valid. */
export function profileOfDraft({ values, certificate, engine, ssh }: ProfileDraft): Profile {
  const text = (name: string) => (values[name] ?? "").trim()
  const mode = text("sslMode")
  const sslMode = isSslMode(mode) ? mode : "prefer"
  const binding = text("channelBinding")
  const scope: Scope = text("scope") === "repo" ? "repo" : "user"
  const [name, host, database, user] = [text("name"), text("host"), text("database"), text("user")]
  const readOnly = text("readOnly") === "true"
  const { defaultPort, files } = engineWithId(engine).profile
  if (files !== null) {
    return fileProfile({ scope, name }, engine, files.resolve(text("path")), readOnly)
  }
  const port = text("port") === "" ? (defaultPort ?? 0) : Number(text("port"))
  // The authorities of the system are only accepted with a full check.
  const sslRootCert = certificate === "system" && sslMode !== "verify-full" ? null : certificate
  const target = serverTarget(
    { host, port, database, user, sslMode, sslRootCert, readOnly },
    engine === defaultEngineId ? null : engine,
    text("allowCleartextPassword") === "true",
    // The default is the same as no choice, and then it is not written in a file that does without.
    isChannelBinding(binding) && binding !== channelBindings[0] ? binding : null,
    ssh,
  )
  return profileOf({ scope, name }, target)
}

/** The end of a path, which is what tells two projects apart in a narrow place. */
export function endOf(path: string): string {
  const parts = path.split(/[\\/]/)
  return parts.length <= 3 ? path : `…/${parts.slice(-2).join("/")}`
}

/** Says where a scope is, as in `the repository (…/shop/.postuisql)`. */
export function describeScope({ user, repo }: ConfigDirectories, scope: Scope): string {
  return scope === "repo"
    ? `the repository (${endOf(repo ?? "")})`
    : `your home directory (${endOf(user)})`
}

/** The fields of the form: those of every profile, and those that the rules of the engine have. */
function fieldsOf(
  app: App,
  { draft, saved }: ProfileFormOptions,
  { profile: rules }: Engine,
): FormField[] {
  const { directories } = app.services.config
  const { values } = draft
  const scopes: readonly Scope[] = directories.repo === null ? ["user"] : ["repo", "user"]
  const refuseControl = (value: string) =>
    hasControlCharacter(value) ? "Remove the control characters." : null

  function nameProblem(value: string, others: FormValues): string | null {
    const name = value.trim()
    if (profileNameRule(name) !== null) {
      return name.includes("/") ? "Use a name without a slash." : "Choose another name."
    }
    const isTaken = app.state.profiles.items.some(
      (item) =>
        item.name === name &&
        item.scope === others.scope &&
        !(item.name === saved?.name && item.scope === saved.scope),
    )
    return isTaken ? "This name is already used there." : null
  }

  const fields: FormField[] = [
    {
      name: "name",
      label: "Name",
      value: values.name ?? "",
      required: true,
      validate: nameProblem,
    },
    {
      name: "host",
      label: "Host",
      value: values.host ?? "",
      required: true,
      validate: (value) =>
        isProfileHost(value.trim()) ? null : "Use a host name, an IP address or a path.",
    },
    {
      name: "port",
      label: "Port",
      kind: "integer",
      value: values.port ?? "",
      placeholder: String(rules.defaultPort ?? ""),
      validate: (value) => {
        const port = Number(value)
        return port >= 1 && port <= 65535 ? null : "Use a number from 1 to 65535."
      },
    },
    {
      name: "database",
      label: "Database",
      value: values.database ?? "",
      required: true,
      validate: refuseControl,
    },
    {
      name: "user",
      label: "User",
      value: values.user ?? "",
      required: true,
      validate: refuseControl,
    },
    {
      name: "password",
      label: "Password",
      kind: "password",
      value: values.password ?? "",
      placeholder: saved === null ? "asked when connecting" : "not changed",
    },
    {
      name: "sslMode",
      label: "SSL mode",
      kind: "choice",
      value: values.sslMode ?? "",
      options: sslModes.map((mode) => ({ value: mode, label: mode })),
    },
    {
      name: "channelBinding",
      // Short, because the longest label is the width that all the values lose at 80 columns.
      label: "SSL binding",
      kind: "choice",
      value: values.channelBinding ?? "",
      options: channelBindings.map((mode) => ({ value: mode, label: mode })),
    },
    {
      name: "allowCleartextPassword",
      label: "Cleartext password",
      kind: "toggle",
      value: values.allowCleartextPassword ?? "",
    },
    {
      name: "path",
      label: "File",
      value: values.path ?? "",
      required: true,
      validate: refuseControl,
    },
    { name: "readOnly", label: "Read-only", kind: "toggle", value: values.readOnly ?? "" },
    {
      name: "scope",
      label: "Save in",
      kind: "choice",
      value: values.scope ?? "",
      options: scopes.map((scope) => ({ value: scope, label: describeScope(directories, scope) })),
    },
  ]
  const shown: readonly string[] = ["name", ...rules.fields, "readOnly", "scope"]
  return fields.filter(({ name }) => shown.includes(name))
}

/** What says where to connect, which a test of the connection needs, for every engine. */
const testedFields: readonly ProfileField[] = ["host", "port", "database", "user", "path"]

/** What the form says above its fields. */
function messageOf({ profile: rules }: Engine, certificate: string | null): string {
  if (rules.files !== null) {
    return "A path that is not whole starts from the directory where PostuiSQL was opened."
  }
  const checked =
    certificate === null
      ? ""
      : ` The server is checked against ${describeCertificate(certificate)}.`
  return `Paste a ${rules.urlSchemes[0] ?? ""}:// URL to fill the form.${checked}`
}

/** Asks to fill in a profile. Gives null when the user cancels. */
export async function askProfile(
  app: App,
  options: ProfileFormOptions,
): Promise<ProfileDraft | null> {
  const { title, draft, saved, note } = options
  const { ssh } = draft
  let { certificate, engine } = draft
  const take = (pasted: PastedUrl | null, current: FormValues): PastedFields | null => {
    if (pasted === null || !pasted.valid) {
      return pasted?.fields ?? null
    }
    certificate = pasted.certificate
    if (pasted.engine === engine) {
      return pasted.fields
    }
    engine = pasted.engine
    const next: ProfileDraft = { values: current, certificate, engine, ssh }
    return {
      values: pasted.fields.values,
      note: pasted.fields.note,
      focus: pasted.fields.focus,
      // Those of the other engine, with what both have. The URL then fills them.
      replacement: {
        message: messageOf(engineWithId(engine), null),
        fields: fieldsOf(app, { title, draft: next, saved, note }, engineWithId(engine)),
      },
    }
  }
  const values = await form(app, {
    title,
    message: messageOf(engineWithId(engine), certificate),
    fields: fieldsOf(app, options, engineWithId(engine)),
    note,
    component: profileFormComponent,
    onPaste: (text, current) => take(readPastedUrl(text, current), current),
    // Not every terminal marks a paste: the URL is then typed in the first field.
    onTyped: (current) => take(readTypedUrl(current, draft.values.name ?? ""), current),
    check: {
      label: "Testing the connection",
      needs: testedFields,
      run: (current, signal) => {
        const target = targetOf(profileOfDraft({ values: current, certificate, engine, ssh }))
        const password = current.password ?? ""
        return testConnection(app, target, saved, password === "" ? null : password, signal)
      },
    },
  })
  return values === null ? null : { values, certificate, engine, ssh }
}
