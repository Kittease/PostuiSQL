// Two connections: what one changes in a shared state is seen by the other, and nothing else is.
// scriptc copies an object that is passed as another type, which only the changes can show.
import { createSharedStates } from "../../../src/generated/states.ts"
import { type AppState, createState } from "../../../src/ui/state.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "shared, one: wide user/shop true :w 1",
  "shared, other: wide user/shop true :w 1",
  "own, one: 1 shop-local",
  "own, other: 0 null",
  "back, one: narrow",
  "apart: default  false  0",
]

export async function run(): Promise<void> {
  const shared = createSharedStates()
  const one = createState(undefined, undefined, shared)
  const other = createState(undefined, undefined, shared)
  const describeShared = ({ panelSizes, passwords, commandLine, queries }: AppState) =>
    [
      panelSizes.name,
      [...passwords.declined].join(","),
      passwords.keychainReported,
      commandLine.history.join(","),
      queries.reads,
    ].join(" ")
  const describeOwn = ({ queue, session }: AppState) =>
    `${queue.changes.length} ${session.connecting}`

  one.panelSizes.name = "wide"
  one.passwords.declined.add("user/shop")
  one.passwords.keychainReported = true
  one.commandLine.history = [":w"]
  one.queries.reads++
  one.queue.insert({ schema: "public", name: "orders" }, [])
  one.session.connecting = "shop-local"
  console.log("shared, one:", describeShared(one))
  console.log("shared, other:", describeShared(other))
  console.log("own, one:", describeOwn(one))
  console.log("own, other:", describeOwn(other))

  other.panelSizes.name = "narrow"
  console.log("back, one:", one.panelSizes.name)
  console.log("apart:", describeShared(createState()))
}
