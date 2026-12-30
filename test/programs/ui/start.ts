// Opening on a profile, then on a URL: what is kept of each for the next time.
import { createFakeServices, sampleProfiles } from "../../../src/core/fakes/index.ts"
import { serverOf } from "../../../src/launch.ts"
import { openObject } from "../../../src/ui/actions.ts"
import { currentItem } from "../../../src/ui/components/list.ts"
import { lastSessionPath } from "../../../src/ui/last-session.ts"
import { openStart, type Start } from "../../../src/ui/start.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  '{"profile":{"scope":"user","name":"shop-prod"},"repository":null,"table":{"schema":"public","name":"orders"}}',
  "db.internal/shop",
  "user/shop-prod",
]

export async function run(): Promise<void> {
  const services = createFakeServices()
  services.connections.password = "s3cret"
  services.secrets.fallback = { password: "s3cret", source: "pgpass" }
  const system = { platform: "linux", env: {}, homeDirectory: "/home/ada" } as const
  const [, , prod] = sampleProfiles
  const starts: Start[] = [
    {
      kind: "server",
      server: serverOf("postgres://ada:s3cret@db.internal:5433/shop?keepalives=1", system),
    },
  ]
  if (prod !== undefined) {
    starts.unshift({ kind: "profile", profile: prod })
  }
  for (const start of starts) {
    const ui = openUiTest({ services })
    ui.app.run(() => openStart(ui.app, start))
    await ui.settle()
    console.log(ui.screen(), ui.app.state.focus, ui.app.state.notifications.at(0)?.message)
    ui.update((state) =>
      openObject(state, { kind: "table", relation: { schema: "public", name: "orders" } }),
    )
    ui.app.detach()
    await ui.app.idle()
    console.log(services.files.contents.get(lastSessionPath(services)))
  }
  const next = openUiTest({ services })
  await next.settle()
  console.log(currentItem(next.app.state.profiles.list)?.id)
  next.press("enter")
  await next.settle()
  console.log(next.screen())
  services.files.contents.set(lastSessionPath(services), "{")
  const damaged = openUiTest({ services })
  await damaged.settle()
  console.log(currentItem(damaged.app.state.profiles.list)?.id)
}
