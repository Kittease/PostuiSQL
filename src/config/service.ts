// Everything PostuiSQL reads from and writes to `.postuisql/`, as the rest of the program sees it.
import { join } from "node:path"
import type { ConfigService, Profile, ScopedStore } from "../core/index.ts"
import type { ConfigLocations } from "./paths.ts"
import { createProfileStore, type ProfileDirectories } from "./profiles.ts"
import { createReportStore } from "./reports.ts"
import { loadSettings } from "./settings.ts"
import { createSnippetStore } from "./snippets.ts"

/** Opens the configuration of both scopes. The directories may not exist yet. */
export function createConfigService(locations: ConfigLocations): ConfigService {
  const { user } = locations
  const repo = locations.repo ?? null
  return {
    directories: { user, repo, state: join(user, "state") },
    profiles: savedProfiles({ user, repo }),
    snippets: createSnippetStore(locations),
    reports: createReportStore(locations),
    settings: async () => loadSettings(locations),
  }
}

/** The profile store without what only it can tell: the password it left out of the file. */
function savedProfiles(directories: ProfileDirectories): ScopedStore<Profile> {
  const store = createProfileStore(directories)
  return {
    list: async () => {
      const { value, problems } = await store.list()
      return { value, problems }
    },
    save: async (profile) => {
      const { scope, name, host, port, database, user, sslMode, sslRootCert, readOnly } = profile
      await store.save({
        scope,
        name,
        host,
        port,
        database,
        user,
        sslMode,
        sslRootCert,
        readOnly,
      })
    },
    rename: (profile, name) => store.rename(profile, name),
    remove: (profile) => store.remove(profile),
  }
}
