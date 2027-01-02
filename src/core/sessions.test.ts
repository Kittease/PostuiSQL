import assert from "node:assert/strict"
import { test } from "node:test"
import {
  inSessionOrder,
  type ServerSession,
  type SessionOrigin,
  type SessionState,
  whyNotStopped,
} from "./sessions.ts"

function session(
  id: number,
  state: SessionState,
  stateSeconds: number | null = null,
  origin: SessionOrigin = "client",
): ServerSession {
  return {
    id,
    startedAt: null,
    origin,
    user: "ada",
    database: "shop",
    application: null,
    client: null,
    state,
    stateSeconds,
    transactionSeconds: null,
    blockedBy: [],
    statement: null,
    statementId: null,
  }
}

test("those to look at come first, and the longest in each state", () => {
  const sessions = [
    session(1, "hidden"),
    session(2, "idle", 40),
    session(3, "failed-transaction", 1),
    session(4, "idle"),
    session(5, "running", 3),
    session(6, "idle", 40),
    session(7, "in-transaction", 9),
    session(8, "running", 360),
    session(9, "waiting", 0),
  ]
  assert.deepEqual(
    inSessionOrder(sessions).map(({ id }) => id),
    [9, 8, 5, 7, 3, 2, 6, 4, 1],
  )
  assert.equal(sessions[0]?.id, 1)
})

test("what nobody should stop has its sentence", () => {
  const hidden = "What session 7 does is hidden, so it can be neither cancelled nor ended."
  const needed = "Session 7 belongs to the server itself, which needs it."
  const nothing = "Session 7 runs nothing, so there is no statement to cancel."
  const expected: [SessionState, SessionOrigin, cancel: string | null, end: string | null][] = [
    ["waiting", "client", null, null],
    ["running", "client", null, null],
    ["in-transaction", "client", nothing, null],
    ["failed-transaction", "client", nothing, null],
    ["idle", "client", nothing, null],
    ["hidden", "client", hidden, hidden],
    ["hidden", "server", hidden, hidden],
    ["running", "server", needed, needed],
    ["running", "server-task", null, needed],
  ]
  for (const [state, origin, cancel, end] of expected) {
    const one = session(7, state, null, origin)
    assert.deepEqual(
      [whyNotStopped(one, "cancel"), whyNotStopped(one, "end")],
      [cancel, end],
      `${state} ${origin}`,
    )
  }
})
