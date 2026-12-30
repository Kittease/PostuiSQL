import assert from "node:assert/strict"
import { test } from "node:test"
import { PgError, RefusedError } from "../core/errors.ts"
import type { BackendMessage } from "./protocol/messages.ts"
import { BackendParser } from "./protocol/parser.ts"
import { messageFixtures } from "./protocol/testing.ts"
import { copyRefusal, ResultCollector } from "./results.ts"

const complete = (command: string): BackendMessage => ({ type: "commandComplete", command })
const row = (value: string): BackendMessage => ({ type: "dataRow", row: [value] })

/** The message of a fixture of the protocol. */
function fixture(name: string): BackendMessage {
  const bytes = messageFixtures.find((one) => one.name === name)?.bytes
  const [message] = new BackendParser().push(bytes ?? Buffer.alloc(0))
  assert.ok(message, name)
  return message
}

const copyOut = fixture("CopyOutResponse")
const copyIn = fixture("CopyInResponse")
const failure = fixture("ErrorResponse with every field, and one that does not exist")

function collect(...messages: BackendMessage[]) {
  const collector = new ResultCollector()
  for (const message of messages) {
    collector.add(message)
  }
  return collector.finish()
}

test("rows, fields and notices belong to the statement they came with", () => {
  const field = { name: "n", typeOid: 23, typeModifier: -1, tableOid: 0, columnNumber: 0 }
  const results = collect(
    { type: "rowDescription", fields: [field] },
    row("1"),
    fixture("NoticeResponse with few fields"),
    complete("SELECT 1"),
    complete("INSERT 0 12"),
    complete("CREATE TABLE"),
    { type: "emptyQueryResponse" },
  )
  assert.deepEqual(
    results.map(({ fields, rows, command, rowCount, notices }) => [
      fields.length,
      rows,
      command,
      rowCount,
      notices.map((notice) => notice.message),
    ]),
    [
      [1, [["1"]], "SELECT 1", 1, ["hi"]],
      [0, [], "INSERT 0 12", 12, []],
      [0, [], "CREATE TABLE", null, []],
      [0, [], "", null, []],
    ],
  )
})

test("an error replaces the results and keeps every field", () => {
  assert.ok(failure.type === "errorResponse")
  const { localizedSeverity: _, ...fields } = failure.fields
  assert.throws(
    () => collect(complete("BEGIN"), failure),
    (error) => {
      assert.ok(error instanceof PgError)
      assert.deepEqual({ ...error, message: error.message }, { ...fields, name: "PgError" })
      return true
    },
  )
})

test("a refused COPY says whether what follows it ran", () => {
  const refused = (more: string) => (error: unknown) =>
    error instanceof RefusedError && error.message === copyRefusal + more
  assert.throws(() => collect(copyIn, failure), refused(""))
  assert.throws(() => collect(copyOut, { type: "copyDone" }, complete("COPY 3")), refused(""))
  assert.throws(
    () => collect(copyOut, complete("COPY 3"), complete("DELETE 1")),
    refused(" The statements after it did run."),
  )
  assert.throws(
    () => collect(copyOut, complete("COPY 3"), complete("DELETE 1"), failure),
    refused(""),
  )
})
