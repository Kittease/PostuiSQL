import assert from "node:assert/strict"
import { describe, test } from "node:test"
import type { FormValues } from "../components/dialog.ts"
import { readPastedUrl, readTypedUrl } from "./pasted-url.ts"

const empty: FormValues = {
  name: "",
  host: "old.example.com",
  port: "6543",
  user: "",
  password: "",
}

/** Reads a URL that is one. */
function read(url: string, current = empty) {
  const pasted = readPastedUrl(url, current)
  assert.ok(pasted, url)
  return pasted
}

test("a whole URL fills every field it speaks of, the password decoded", () => {
  const { valid, certificate, fields } = read(
    " postgres://ada:p%40ss%2Fword@db.example.com:5433/shop?sslmode=require\n",
  )
  assert.equal(valid, true)
  assert.equal(certificate, null)
  assert.deepEqual(fields, {
    values: {
      name: "shop",
      host: "db.example.com",
      port: "5433",
      database: "shop",
      user: "ada",
      password: "p@ss/word",
      sslMode: "require",
      channelBinding: "prefer",
    },
    note: { level: "info", text: "Filled from the URL." },
    focus: "name",
  })
})

test("what a URL leaves out has the default of libpq, not the value of the form", () => {
  const { values } = read("postgresql://ada@localhost", { ...empty, password: "old" }).fields
  assert.deepEqual(values, {
    name: "ada",
    host: "localhost",
    port: "5432",
    database: "ada",
    user: "ada",
    password: "",
    sslMode: "prefer",
    channelBinding: "prefer",
  })
})

test("the name already typed stays, and so does the user when the URL has none", () => {
  const { values } = read("postgres://[::1]/shop", { ...empty, name: "mine", user: "ada" }).fields
  assert.equal(values.name, "mine")
  assert.equal(values.user, "ada")
  assert.equal(values.host, "::1")
})

test("a database whose name cannot be the one of a profile gives none", () => {
  assert.equal(read("postgres://ada@localhost/a%2Fb").fields.values.name, "")
})

describe("sslrootcert", () => {
  test("is kept and shown when it is system or a whole path", () => {
    const system = read("postgres://ada@db/shop?sslrootcert=system")
    assert.equal(system.certificate, "system")
    assert.equal(system.fields.values.sslMode, "verify-full")
    assert.match(system.fields.note?.text ?? "", /checked against the authorities of the system\./)
    const file = read("postgres://ada@db/shop?sslmode=verify-ca&sslrootcert=/etc/ca.pem")
    assert.equal(file.certificate, "/etc/ca.pem")
    assert.match(file.fields.note?.text ?? "", /checked against \/etc\/ca\.pem\./)
    assert.equal(file.fields.note?.level, "info")
  })

  test("is left out when it is a relative path, and the note says so", () => {
    const { certificate, fields } = read("postgres://ada@db/shop?sslrootcert=ca.pem")
    assert.equal(certificate, null)
    assert.equal(fields.note?.level, "warning")
    assert.match(fields.note?.text ?? "", /sslrootcert was left out: write the whole path/)
  })
})

test("the options that a profile cannot keep are named", () => {
  const url = "postgres://ada@db/shop?connect_timeout=5&application_name=x&keepalives=1"
  const { note } = read(url).fields
  assert.equal(note?.level, "warning")
  assert.match(note?.text ?? "", /A profile cannot keep application_name, connect_timeout\./)
  assert.match(note?.text ?? "", /"keepalives" is not supported and was ignored\./)
})

test("channel_binding fills its field, which goes back to the default without it", () => {
  const { note, values } = read("postgres://ada@db/shop?channel_binding=require").fields
  assert.equal(values.channelBinding, "require")
  assert.equal(note?.text, "Filled from the URL.")
  assert.equal(read("postgres://ada@db/shop").fields.values.channelBinding, "prefer")
  assert.equal("channelBinding" in read("mysql://ada@db/shop").fields.values, false)
})

test("a URL with a mistake changes nothing, and its password is not in the message", () => {
  for (const url of [
    "postgres://ada:hunter2@db:99999/shop",
    "postgres://ada:hunter2@x@db/shop",
    "postgres://ada:hunter2@db/shop?nope=hunter2",
    "postgres://ada:hunter2%@db/shop",
  ]) {
    const { valid, fields } = read(url)
    assert.equal(valid, false, url)
    assert.deepEqual(fields.values, {})
    assert.equal(fields.focus, null)
    assert.equal(fields.note?.level, "error")
    assert.doesNotMatch(fields.note?.text ?? "", /hunter2/)
  }
})

test("a URL typed as the name gives way to the earlier name, or to the database", () => {
  const typed: FormValues = { ...empty, name: "postgres://db/sales", user: "ada" }
  assert.equal(readTypedUrl(typed, "")?.fields.values.name, "sales")
  assert.equal(readTypedUrl(typed, "mine")?.fields.values.name, "mine")
  assert.equal(readTypedUrl(typed, "")?.fields.values.user, "ada")
  assert.equal(readTypedUrl({ ...empty, name: "sales" }, ""), null)
})

test("any other text is not for the form", () => {
  for (const text of [
    "",
    "shop",
    "db.example.com",
    "oracle://ada@db/shop",
    "host=db",
    "postgres:",
  ]) {
    assert.equal(readPastedUrl(text, empty), null, text)
  }
})
