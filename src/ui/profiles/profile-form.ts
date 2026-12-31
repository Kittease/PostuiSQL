// The form of a profile: its fields, what is wrong in them, and the profile they make.
import {
  type ConfigDirectories,
  hasControlCharacter,
  isProfileHost,
  isSslMode,
  type Profile,
  profileNameRule,
  type Scope,
  type ScopedRef,
  sslModes,
  targetOf,
} from "../../core/index.ts"
import { type FormField, type FormNote, type FormValues, form } from "../components/dialog.ts"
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
  values.user = profile.user
  values.password = ""
  values.sslMode = profile.sslMode
  values.readOnly = String(profile.readOnly)
  values.scope = profile.scope
  return { values, certificate: profile.sslRootCert }
}

/** The profile that the fields make. Their values must be valid. */
export function profileOfDraft({ values, certificate }: ProfileDraft): Profile {
  const text = (name: string) => (values[name] ?? "").trim()
  const mode = text("sslMode")
  const sslMode = isSslMode(mode) ? mode : "prefer"
  return {
    scope: text("scope") === "repo" ? "repo" : "user",
    name: text("name"),
    host: text("host"),
    port: text("port") === "" ? 5432 : Number(text("port")),
    database: text("database"),
    user: text("user"),
    sslMode,
    // The authorities of the system are only accepted with a full check.
    sslRootCert: certificate === "system" && sslMode !== "verify-full" ? null : certificate,
    readOnly: text("readOnly") === "true",
  }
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

function fieldsOf(app: App, { draft, saved }: ProfileFormOptions): FormField[] {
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

  return [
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
      placeholder: "5432",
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
    { name: "readOnly", label: "Read-only", kind: "toggle", value: values.readOnly ?? "" },
    {
      name: "scope",
      label: "Save in",
      kind: "choice",
      value: values.scope ?? "",
      options: scopes.map((scope) => ({ value: scope, label: describeScope(directories, scope) })),
    },
  ]
}

/** Asks to fill in a profile. Gives null when the user cancels. */
export async function askProfile(
  app: App,
  options: ProfileFormOptions,
): Promise<ProfileDraft | null> {
  const { title, draft, saved, note } = options
  let { certificate } = draft
  const checked =
    certificate === null
      ? ""
      : ` The server is checked against ${describeCertificate(certificate)}.`
  const take = (pasted: PastedUrl | null) => {
    if (pasted?.valid === true) {
      certificate = pasted.certificate
    }
    return pasted?.fields ?? null
  }
  const values = await form(app, {
    title,
    message: `Paste a postgres:// URL to fill the form.${checked}`,
    fields: fieldsOf(app, options),
    note,
    component: profileFormComponent,
    onPaste: (text, current) => take(readPastedUrl(text, current)),
    // Not every terminal marks a paste: the URL is then typed in the first field.
    onTyped: (current) => take(readTypedUrl(current, draft.values.name ?? "")),
    check: {
      label: "Testing the connection",
      needs: ["host", "port", "database", "user"],
      run: (current, signal) => {
        const target = targetOf(profileOfDraft({ values: current, certificate }))
        const password = current.password ?? ""
        return testConnection(app, target, saved, password === "" ? null : password, signal)
      },
    },
  })
  return values === null ? null : { values, certificate }
}
