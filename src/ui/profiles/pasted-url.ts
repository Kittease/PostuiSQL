// Fills the form of a profile from a connection URL.
import { isAbsolute } from "node:path"
import { channelBindings, profileNameRule, type UrlFields } from "../../core/index.ts"
import { engineOfUrl } from "../../engines/index.ts"
import type { FormNote, FormValues, PastedFields } from "../components/dialog.ts"
import { nameForFile } from "../file-path.ts"

/** What a pasted URL says, for a form that holds a profile. */
export interface PastedUrl {
  /** False when the URL has a mistake: the note says which, and nothing changes. */
  readonly valid: boolean
  readonly fields: PastedFields
  /** The `sslrootcert` of the URL, which has no field. Null when there is none to keep. */
  readonly certificate: string | null
  /** The id of the engine of the URL. */
  readonly engine: string
}

/**
 * Reads a pasted URL of one of the engines, such as `postgres://`. Gives null for any other text.
 * What the URL leaves out has the default value of its engine, except the user name, which stays the
 * one of the form.
 *
 * A URL with a mistake changes no field: its text, which can have a password, is not shown.
 */
export function readPastedUrl(text: string, current: FormValues): PastedUrl | null {
  const url = text.trim()
  const engine = engineOfUrl(url)
  if (engine === null) {
    return null
  }
  try {
    const read: UrlFields = engine.profile.readUrlFields(url, current.user ?? "")
    const { database, sslRootCert: certificate, left, warnings } = read
    const name = current.name ?? ""
    const values: Record<string, string> = {}
    if (engine.profile.files !== null) {
      values.name = name === "" ? nameForFile(database) : name
      values.path = database
      const note: FormNote = { level: "info", text: "Filled from the URL." }
      return {
        valid: true,
        fields: { values, note, focus: "name" },
        certificate: null,
        engine: engine.id,
      }
    }
    // A name to start from, which the user can change.
    values.name = name === "" && profileNameRule(database) === null ? database : name
    values.host = read.host
    values.port = String(read.port)
    values.database = database
    values.user = read.user
    values.password = read.password?.reveal() ?? ""
    values.sslMode = read.sslMode
    if (engine.profile.fields.includes("channelBinding")) {
      values.channelBinding = read.channelBinding ?? channelBindings[0]
    }
    if (engine.profile.fields.includes("allowCleartextPassword")) {
      values.allowCleartextPassword = String(read.allowCleartextPassword === true)
    }
    // From where would a relative path start? The URL does not say it.
    const isKept = certificate === "system" || (certificate !== null && isAbsolute(certificate))
    const notes = ["Filled from the URL."]
    if (isKept) {
      notes.push(`The server is checked against ${describeCertificate(certificate)}.`)
    } else if (certificate !== null) {
      notes.push("Its sslrootcert was left out: write the whole path.")
    }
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
      engine: engine.id,
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    const note: FormNote = { level: "error", text: reason }
    const fields: PastedFields = { values: {}, note, focus: null }
    return { valid: false, fields, certificate: null, engine: engine.id }
  }
}

/**
 * Reads a URL such as `postgres://` that was typed as the name of the profile, as if it was pasted.
 * `name` is the one that the form started with, which the URL took the place of.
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
