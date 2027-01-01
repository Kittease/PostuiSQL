// What two connections have in common, and what each has of its own.
import assert from "node:assert/strict"
import { test } from "node:test"
import { createSharedStates } from "../generated/states.ts"
import { createState } from "./state.ts"

test("two states made from the same shared ones only have those in common", () => {
  const shared = createSharedStates()
  const one = createState(undefined, undefined, shared)
  const other = createState(undefined, undefined, shared)
  assert.equal(one.commandLine, other.commandLine)
  assert.equal(one.panelSizes, other.panelSizes)
  assert.equal(one.passwords, other.passwords)
  assert.equal(one.profiles, other.profiles)
  assert.equal(one.queries, other.queries)
  // What would write to the wrong server if it were shared.
  assert.notEqual(one.queue, other.queue)
  assert.notEqual(one.session, other.session)
  assert.notEqual(one.buffers, other.buffers)
})

test("two states made apart have nothing in common", () => {
  const one = createState()
  const other = createState()
  assert.notEqual(one.panelSizes, other.panelSizes)
  assert.notEqual(one.passwords, other.passwords)
})

test("a shared state cannot be replaced in one connection only", () => {
  const state = createState()
  const { commandLine, panelSizes, passwords, profiles, queries } = createSharedStates()
  // npm run typecheck fails when one of these lines has no error.
  // @ts-expect-error
  state.commandLine = commandLine
  // @ts-expect-error
  state.panelSizes = panelSizes
  // @ts-expect-error
  state.passwords = passwords
  // @ts-expect-error
  state.profiles = profiles
  // @ts-expect-error
  state.queries = queries
  // One of a connection can be.
  state.queue = createState().queue
})
