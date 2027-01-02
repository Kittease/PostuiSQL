// In-memory implementations of the contracts, for tests and the demo.
export { inventedAdmin } from "./admin.ts"
export { type FakeBackup, FakeBackups } from "./backups.ts"
export { FakeCatalog } from "./catalog.ts"
export { FakeConfig, FakeStore, sampleProfiles, sampleReports, sampleSnippets } from "./config.ts"
export { FakeConnection } from "./connection.ts"
export { FakeConnections, FakeTunnel } from "./connections.ts"
export { FakeData } from "./data.ts"
export {
  columnField,
  computedField,
  type FakeAnswer,
  type FakeContent,
  FakeDatabase,
  type FakeTable,
} from "./database.ts"
export { inventedDialect } from "./dialect.ts"
export { inventedProfile } from "./profile-rules.ts"
export { createFakeServices, type FakeServices } from "./services.ts"
export {
  createShopDatabase,
  type FakeTableOptions,
  fakeColumn,
  fakeTable,
  sampleSql,
} from "./shop.ts"
export { FakeClipboard, FakeClock, FakeExternalEditor, FakeFiles, FakeSecrets } from "./system.ts"
