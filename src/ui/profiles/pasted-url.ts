// Fills the form of a profile from a connection URL.
import { isAbsolute } from "node:path"
import { profileNameRule } from "../../core/index.ts"
import { parseConnectionString } from "../../pg/params.ts"
import type { FormNote, FormValues, PastedFields } from "../components/dialog.ts"

/** What a pasted URL says, for a form that holds a profile. */
export interface PastedUrl {
  /** False when the URL has a mistake: the note says which, and nothing changes. */
  readonly valid: boolean
  readonly fields: PastedFields
  /** The `sslrootcert` of the URL, which has no field. Null when there is none to keep. */
  readonly certificate: string | null
}

const connectionUrl = /^\s*postgres(ql)?:\/\//i

/**
 * Reads a pasted `postgres://` URL. Gives null for any other text. As for libpq, what the URL leaves
 * out has its default value, except the user name, which stays the one of the form.
 *
 * A URL with a mistake changes no field: its text, which can have a password, is not shown.
 */
export function readPastedUrl(text: string, current: FormValues): PastedUrl | null {
  if (!connectionUrl.test(text)) {
    return null
  }
  try {
    const { options, warnings } = parseConnectionString(text.trim())
    const user = options.user ?? current.user ?? ""
    const database = options.database ?? user
    const name = current.name ?? ""
    const values: Record<string, string> = {}
    // A name to start from, which the user can change.
    values.name = name === "" && profileNameRule(database) === null ? database : name
    values.host = options.host ?? "localhost"
    values.port = String(options.port ?? 5432)
    values.database = database
    values.user = user
    values.password = options.password?.reveal() ?? ""
    values.sslMode =
      options.sslMode ?? (options.sslRootCert === "system" ? "verify-full" : "prefer")
    const certificate = options.sslRootCert ?? null
    // From where would a relative path start? The URL does not say it.
    const isKept = certificate === "system" || (certificate !== null && isAbsolute(certificate))
    const notes = ["Filled from the URL."]
    if (isKept) {
      notes.push(`The server is checked against ${describeCertificate(certificate)}.`)
    } else if (certificate !== null) {
      notes.push("Its sslrootcert was left out: write the whole path.")
    }
    const left = [
      options.applicationName === undefined ? "" : "application_name",
      options.connectTimeout === undefined ? "" : "connect_timeout",
      options.options === undefined ? "" : "options",
    ].filter((option) => option !== "")
    if (left.length > 0) {
      notes.push(`A profile cannot keep ${left.join(", ")}.`)
    }
    const complete = notes.length === (isKept ? 2 : 1) && warnings.length === 0
    const note: FormNote = {
      level: complete ? "info" : "warning",
      text: [...notes, ...warnings].join(" "),
    }
    return {
      valid: true,
      fields: { values, note, focus: "name" },
      certificate: isKept ? certificate : null,
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    const note: FormNote = { level: "error", text: reason }
    return { valid: false, fields: { values: {}, note, focus: null }, certificate: null }
  }
}

/**
 * Reads a `postgres://` URL that was typed as the name of the profile, as if it was pasted. `name` is
 * the one that the form started with, which the URL took the place of.
 */
export function readTypedUrl(current: FormValues, name: string): PastedUrl | null {
  const values: Record<string, string> = {}
  values.name = name
  values.user = current.user ?? ""
  return readPastedUrl(current.name ?? "", values)
}

/** Names what a server certificate is checked against. */
export function describeCertificate(certificate: string): string {
  return certificate === "system" ? "the authorities of the system" : certificate
}
