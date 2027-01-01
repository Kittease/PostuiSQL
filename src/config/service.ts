// Everything PostuiSQL reads from and writes to `.postuisql/`, as the rest of the program sees it.
import { join } from "node:path"
import type { ConfigService, Engine, Profile, SavedProfiles } from "../core/index.ts"
import type { ConfigLocations } from "./paths.ts"
import { createProfileStore, type ProfileDirectories, type ProfileDraft } from "./profiles.ts"
import { createReportStore } from "./reports.ts"
import { loadSettings } from "./settings.ts"
import { createSnippetStore } from "./snippets.ts"

/**
 * Opens the configuration of both scopes. The directories may not exist yet.
 *
 * @param engines those that a profile can be of.
 */
export function createConfigService(
  locations: ConfigLocations,
  engines: readonly Engine[],
): ConfigService {
  const { user } = locations
  const repo = locations.repo ?? null
  return {
    directories: { user, repo, state: join(user, "state") },
    profiles: savedProfiles({ user, repo }, engines),
    snippets: createSnippetStore(locations),
    reports: createReportStore(locations),
    settings: async () => loadSettings(locations),
  }
}

/** The profile store without what only it can tell: the password it left out of the file. */
function savedProfiles(directories: ProfileDirectories, engines: readonly Engine[]): SavedProfiles {
  const store = createProfileStore(directories, engines)
  return {
    list: async () => {
      const { value, problems } = await store.list()
      return { value, problems }
    },
    create: async (profile) => {
      await store.create(draftOf(profile))
    },
    save: async (profile) => {
      await store.save(draftOf(profile))
    },
    rename: (profile, name) => store.rename(profile, name),
    remove: (profile) => store.remove(profile),
  }
}

/** The native build copies an object that changes type, and this makes the copy explicit. */
function draftOf(profile: Profile): ProfileDraft {
  const { scope, name, host, port, database, user, sslMode, sslRootCert, readOnly, engine } =
    profile
  const { channelBinding, allowCleartextPassword, ssh } = profile
  if (ssh !== undefined) {
    return {
      scope,
      name,
      host,
      port,
      database,
      user,
      sslMode,
      sslRootCert,
      readOnly,
      channelBinding,
      engine,
      allowCleartextPassword,
      ssh,
    }
  }
  if (engine === undefined && channelBinding !== undefined) {
    return {
      scope,
      name,
      host,
      port,
      database,
      user,
      sslMode,
      sslRootCert,
      readOnly,
      channelBinding,
    }
  }
  if (engine !== undefined && profile.allowCleartextPassword === true) {
    return {
      scope,
      name,
      host,
      port,
      database,
      user,
      sslMode,
      sslRootCert,
      readOnly,
      engine,
      allowCleartextPassword: true,
    }
  }
  return engine === undefined
    ? { scope, name, host, port, database, user, sslMode, sslRootCert, readOnly }
    : { scope, name, host, port, database, user, sslMode, sslRootCert, readOnly, engine }
}
