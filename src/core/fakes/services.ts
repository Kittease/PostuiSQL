import type { Services } from "../services.ts"
import { FakeBackups } from "./backups.ts"
import { FakeCatalog } from "./catalog.ts"
import { FakeConfig } from "./config.ts"
import { FakeConnections } from "./connections.ts"
import { FakeData } from "./data.ts"
import type { FakeDatabase } from "./database.ts"
import { createShopDatabase } from "./shop.ts"
import { FakeClipboard, FakeClock, FakeExternalEditor, FakeFiles, FakeSecrets } from "./system.ts"

/** The services in memory, with the controls each fake gives to tests. */
export interface FakeServices extends Services {
  /** The database every sample profile points to. */
  readonly shop: FakeDatabase
  readonly connections: FakeConnections
  readonly catalog: FakeCatalog
  readonly data: FakeData
  readonly backups: FakeBackups
  readonly config: FakeConfig
  readonly secrets: FakeSecrets
  readonly clipboard: FakeClipboard
  readonly externalEditor: FakeExternalEditor
  readonly clock: FakeClock
  readonly files: FakeFiles
}

/** Creates services that share nothing with those of another call. */
export function createFakeServices(shop: FakeDatabase = createShopDatabase()): FakeServices {
  const clock = new FakeClock()
  const connections = new FakeConnections(shop)
  const files = new FakeFiles()
  return {
    shop,
    connections,
    catalog: new FakeCatalog(() => connections.databases.map((database) => database.name)),
    data: new FakeData(clock),
    backups: new FakeBackups(files),
    config: new FakeConfig(),
    secrets: new FakeSecrets(),
    clipboard: new FakeClipboard(),
    externalEditor: new FakeExternalEditor(),
    clock,
    files,
  }
}
