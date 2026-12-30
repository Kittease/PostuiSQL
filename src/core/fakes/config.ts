import type { Profile } from "../profile.ts"
import type { Report } from "../report.ts"
import type { Scope, ScopedRef } from "../scope.ts"
import type {
  ConfigDirectories,
  ConfigProblem,
  ConfigService,
  Loaded,
  SavedProfiles,
  ScopedStore,
} from "../services.ts"
import { defaultSettings, type Settings } from "../settings.ts"
import type { Snippet } from "../snippet.ts"
import { Gate } from "./gate.ts"
import { sampleSql } from "./shop.ts"

/** Items kept in memory. */
export class FakeStore<T extends ScopedRef> extends Gate implements ScopedStore<T> {
  /** What is saved, in the order it is listed. */
  items: readonly T[]
  /** What `list` reports beside the items. */
  problems: readonly ConfigProblem[] = []
  private readonly withName: (item: T, name: string) => T

  /**
   * @param withName copies an item under another name. It has to list every property: the native
   * build cannot tell the key order of a spread of `T`.
   */
  constructor(items: readonly T[], withName: (item: T, name: string) => T) {
    super()
    this.items = items
    this.withName = withName
  }

  async list(): Promise<Loaded<readonly T[]>> {
    await this.pass()
    return { value: this.items, problems: this.problems }
  }

  async save(item: T): Promise<void> {
    await this.pass()
    const at = this.find(item.scope, item.name)
    this.items =
      at < 0
        ? [...this.items, item]
        : this.items.map((saved, index) => (index === at ? item : saved))
  }

  async rename(item: ScopedRef, name: string): Promise<void> {
    await this.pass()
    const at = this.find(item.scope, item.name)
    const current = this.items[at]
    if (current === undefined) {
      throw new Error(`There is no ${item.name} to rename.`)
    }
    if (name !== item.name && this.find(item.scope, name) >= 0) {
      throw new Error(`The name ${name} is already used. Choose another one.`)
    }
    const renamed = this.withName(current, name)
    this.items = this.items.map((saved, index) => (index === at ? renamed : saved))
  }

  async remove(item: ScopedRef): Promise<void> {
    await this.pass()
    const at = this.find(item.scope, item.name)
    this.items = this.items.filter((_, index) => index !== at)
  }

  protected find(scope: Scope, name: string): number {
    return this.items.findIndex((item) => item.scope === scope && item.name === name)
  }
}

function sampleProfile(
  scope: Scope,
  name: string,
  host: string,
  { sslMode, readOnly }: Pick<Profile, "sslMode" | "readOnly">,
): Profile {
  // The same key order as `profileWithName`: the native build refuses a type with two orders.
  return {
    scope,
    name,
    host,
    port: 5432,
    database: "shop",
    user: "postgres",
    sslMode,
    sslRootCert: null,
    readOnly,
  }
}

/** The profiles of the prototype. `shop-prod` is read-only. */
export const sampleProfiles: readonly Profile[] = [
  sampleProfile("repo", "shop-local", "localhost", { sslMode: "prefer", readOnly: false }),
  sampleProfile("repo", "shop-staging", "staging.internal", { sslMode: "prefer", readOnly: false }),
  sampleProfile("user", "shop-prod", "db.example.com", { sslMode: "verify-full", readOnly: true }),
]

/** The snippets of the prototype. The first one has a chart. */
export const sampleSnippets: readonly Snippet[] = [
  {
    scope: "repo",
    name: "revenue-by-month",
    text: `-- @title Revenue by month
-- @description Paid and shipped orders
-- @chart bar x=month y=revenue
${sampleSql.revenueByMonth}
`,
    title: "Revenue by month",
    description: "Paid and shipped orders",
    params: [],
    chart: { type: "bar", x: "month", y: ["revenue"], series: null, decimals: null },
  },
  {
    scope: "repo",
    name: "pending-orders",
    text: `${sampleSql.pendingOrders}\n`,
    title: null,
    description: null,
    params: [],
    chart: null,
  },
  {
    scope: "user",
    name: "scratch",
    text: `${sampleSql.scratch}\n`,
    title: null,
    description: null,
    params: [],
    chart: null,
  },
]

/** The dashboard of the prototype. */
export const sampleReports: readonly Report[] = [
  {
    scope: "repo",
    name: "sales-dashboard",
    title: "Sales dashboard",
    refreshSeconds: 60,
    params: [],
    blocks: [
      {
        title: "Revenue this month",
        source: { kind: "sql", sql: sampleSql.revenueThisMonth },
        chart: { type: "value", x: null, y: ["revenue", "previous"], series: null, decimals: null },
        row: 1,
        width: 1,
      },
      {
        title: "Pending orders",
        source: { kind: "snippet", name: "pending-orders" },
        chart: { type: "table", x: null, y: [], series: null, decimals: null },
        row: 1,
        width: 2,
      },
      {
        title: "Revenue by month",
        source: { kind: "snippet", name: "revenue-by-month" },
        chart: { type: "bar", x: "month", y: ["revenue"], series: null, decimals: null },
        row: 2,
        width: 1,
      },
      {
        title: "Orders per day",
        source: { kind: "sql", sql: sampleSql.ordersPerDay },
        chart: { type: "line", x: "day", y: ["orders"], series: null, decimals: null },
        row: 2,
        width: 1,
      },
    ],
  },
]

function profileWithName(profile: Profile, name: string): Profile {
  return {
    scope: profile.scope,
    name,
    host: profile.host,
    port: profile.port,
    database: profile.database,
    user: profile.user,
    sslMode: profile.sslMode,
    sslRootCert: profile.sslRootCert,
    readOnly: profile.readOnly,
  }
}

function snippetWithName(snippet: Snippet, name: string): Snippet {
  return {
    scope: snippet.scope,
    name,
    text: snippet.text,
    title: snippet.title,
    description: snippet.description,
    params: snippet.params,
    chart: snippet.chart,
  }
}

function reportWithName(report: Report, name: string): Report {
  return {
    scope: report.scope,
    name,
    title: report.title,
    refreshSeconds: report.refreshSeconds,
    params: report.params,
    blocks: report.blocks,
  }
}

/**
 * Profiles kept in memory. The class says that it is a `SavedProfiles`: the native build leaves
 * `create` out of an object that is only used as one.
 */
export class FakeProfiles extends FakeStore<Profile> implements SavedProfiles {
  async create(profile: Profile): Promise<void> {
    await this.pass()
    if (this.find(profile.scope, profile.name) >= 0) {
      throw new Error(`The name ${profile.name} is already used. Choose another one.`)
    }
    this.items = [...this.items, profile]
  }
}

/** Configuration kept in memory, filled with the samples. */
export class FakeConfig extends Gate implements ConfigService {
  directories: ConfigDirectories = {
    user: "/home/ada/.postuisql",
    repo: "/work/shop/.postuisql",
    state: "/home/ada/.postuisql/state",
  }
  readonly profiles = new FakeProfiles(sampleProfiles, profileWithName)
  readonly snippets = new FakeStore<Snippet>(sampleSnippets, snippetWithName)
  readonly reports = new FakeStore<Report>(sampleReports, reportWithName)
  /** What `settings` returns. */
  loadedSettings: Loaded<Settings> = { value: defaultSettings, problems: [] }

  async settings(): Promise<Loaded<Settings>> {
    await this.pass()
    return this.loadedSettings
  }
}
