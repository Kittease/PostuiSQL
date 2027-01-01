import type { ProfileRules } from "../profile-rules.ts"

/** The parts of `invented://user@host/database`, the only form of URL that the invented rules know. */
function partsOf(url: string): { user: string; host: string; database: string } {
  const [, user = "", host = "", database = ""] =
    /^invented:\/\/(?:([^@/]*)@)?([^/]*)\/?(.*)$/.exec(url) ?? []
  return { user, host, database }
}

/**
 * The rules of an engine that does not exist, and that differ from those of PostgreSQL: another port,
 * another URL, and no encryption to choose. A test that gives them finds the code that does not follow
 * the rules it receives.
 */
export const inventedProfile: ProfileRules = {
  fields: ["host", "port", "database", "user", "password"],
  defaultPort: 1234,
  urlSchemes: ["invented"],
  files: null,
  readUrl: (url) => {
    const { user, host, database } = partsOf(url)
    return {
      target: {
        host,
        port: 1234,
        database,
        user,
        sslMode: "prefer",
        sslRootCert: null,
        readOnly: false,
        engine: "invented",
      },
      password: null,
      options: {},
      warnings: [],
    }
  },
  readUrlFields: (url, userByDefault) => {
    const { user, host, database } = partsOf(url)
    return {
      host,
      port: 1234,
      database,
      user: user === "" ? userByDefault : user,
      password: null,
      sslMode: "prefer",
      sslRootCert: null,
      left: [],
      warnings: [],
    }
  },
  passwordHelp: "Write it on a stone.",
  passwordElsewhere: "You can use a stone instead.",
  passwordPlace: (source) => `the invented ${source}`,
}
