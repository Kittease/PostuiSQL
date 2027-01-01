// The connection of `DATABASE_URL`: from the environment, a `.env` file, one above, and wrong ones.
import { mkdirSync, writeFileSync } from "node:fs"
import { systemEnvFiles } from "../../../src/config/database-url.ts"
import { type PathEnvironment, systemEnvironment } from "../../../src/config/paths.ts"
import { offerOf } from "../../../src/launch.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "DATABASE_URL env.internal",
  "DATABASE_URL mysql.internal",
  "DATABASE_URL mariadb.internal",
  ".env near.internal",
  "../.env above.internal",
  "line 3 of",
  "must start with postgres://",
]

async function show(value: string | undefined, start: string): Promise<void> {
  const system = systemEnvironment()
  const environment: PathEnvironment = {
    platform: system.platform,
    env: { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, DATABASE_URL: value },
    cwd: system.cwd,
    home: system.home,
    isDirectory: system.isDirectory,
    realPath: system.realPath,
  }
  const { temporary, problem } = await offerOf(environment, systemEnvFiles(), start)
  console.log(temporary?.name, temporary?.server.target.host, temporary?.server.password?.reveal())
  console.log(problem)
}

export async function run(): Promise<void> {
  mkdirSync("api/src", { recursive: true })
  mkdirSync("wrong")
  writeFileSync(
    "api/.env",
    'KEY="a\nDATABASE_URL=b\n"\nDATABASE_URL="postgres://a:p@near.internal"',
  )
  writeFileSync(".env", "export DATABASE_URL = postgres://a:p@above.internal/b?schema=c # d\n")
  writeFileSync("wrong/.env", "A=1\n\nDATABASE_URL='postgres://a:p@b")
  await show("postgres://a:p@env.internal/b", ".")
  await show("oracle://a:p@b", ".")
  await show("mysql://a:p@mysql.internal/b", ".")
  await show("mariadb://a:p@mariadb.internal/b", ".")
  await show(undefined, "api")
  await show("", "api/src")
  await show(undefined, "wrong")
  mkdirSync("other")
  await show(undefined, "other")
  await show("a:p@b", ".")
}
