// Where the configuration lives: the user scope and the repository scope of `docs/spec.md`.
import { realpathSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { posix, win32 } from "node:path"

/** The name of the configuration directory, in the home directory and in repositories. */
export const configDirectoryName = ".postuisql"

/** The configuration directory of each scope. */
export interface ConfigLocations {
  /** `~/.postuisql`. It may not exist yet. */
  user: string
  /**
   * The nearest `.postuisql` above the working directory, or else the one to create in it. With
   * `--project-dir`, the one of that directory. It may not exist yet. Undefined in the home
   * directory, whose `.postuisql` is the user scope.
   */
  repo: string | undefined
}

/** What the locations depend on. Tests inject it to act as another system. */
export interface PathEnvironment {
  platform: NodeJS.Platform
  env: Record<string, string | undefined>
  cwd: string
  /** The home directory to use when the environment does not name one. */
  home: string
  isDirectory: (path: string) => boolean
  /** Resolves symbolic links. Returns the path unchanged when it cannot be resolved. */
  realPath: (path: string) => string
}

/** The environment of the running process. */
export function systemEnvironment(): PathEnvironment {
  return {
    platform: process.platform,
    env: process.env,
    cwd: process.cwd(),
    home: homedir(),
    isDirectory: (path) => {
      try {
        return statSync(path).isDirectory()
      } catch {
        return false
      }
    },
    realPath: (path) => {
      try {
        return realpathSync(path)
      } catch {
        return path
      }
    },
  }
}

/** Returns the home directory: `%USERPROFILE%` on Windows, `$HOME` elsewhere. */
function homeDirectory(environment: PathEnvironment): string {
  const { platform, env, home } = environment
  const named = platform === "win32" ? env.USERPROFILE : env.HOME
  // A relative or empty value would put the configuration in whatever directory is current.
  return named !== undefined && pathOf(environment).isAbsolute(named) ? named : home
}

/** The functions of `node:path` that depend on the system. */
interface PathRules {
  isAbsolute: (path: string) => boolean
  dirname: (path: string) => string
  join: (first: string, second: string) => string
  resolve: (first: string, second?: string) => string
}

// Not the modules themselves: on Windows, scriptc 0.6.0 cannot link a program that holds `posix` or
// `win32` in a variable. It leaves out a part of its runtime that they need.
const posixRules: PathRules = {
  isAbsolute: (path) => posix.isAbsolute(path),
  dirname: (path) => posix.dirname(path),
  join: (first, second) => posix.join(first, second),
  resolve: (first, second = "") => posix.resolve(first, second),
}
const windowsRules: PathRules = {
  isAbsolute: (path) => win32.isAbsolute(path),
  dirname: (path) => win32.dirname(path),
  join: (first, second) => win32.join(first, second),
  resolve: (first, second = "") => win32.resolve(first, second),
}

function pathOf(environment: PathEnvironment): PathRules {
  return environment.platform === "win32" ? windowsRules : posixRules
}

/** Returns a path that the user gave, with the home directory in place of a `~` at its start. */
export function expandHome(environment: PathEnvironment, path: string): string {
  const rest = path.slice(1)
  const separated =
    rest.startsWith("/") || (environment.platform === "win32" && rest.startsWith("\\"))
  if (!path.startsWith("~") || !(rest === "" || separated)) {
    return path
  }
  return pathOf(environment).join(homeDirectory(environment), rest)
}

/** Returns the configuration directory of the user, whether or not it exists. */
export function userDirectory(environment: PathEnvironment): string {
  return pathOf(environment).join(homeDirectory(environment), configDirectoryName)
}

/**
 * Finds the nearest `.postuisql` directory at or above the working directory. The search ends at
 * the filesystem root or at the home directory, whose `.postuisql` is the user scope.
 */
export function findRepositoryDirectory(environment: PathEnvironment): string | undefined {
  const path = pathOf(environment)
  let directory = path.resolve(environment.cwd)
  while (!isHome(environment, directory)) {
    const candidate = path.join(directory, configDirectoryName)
    if (environment.isDirectory(candidate)) {
      return candidate
    }
    const parent = path.dirname(directory)
    if (parent === directory) {
      return undefined
    }
    directory = parent
  }
  return undefined
}

/**
 * The working directory and those above it, the nearest first. The last one is the home directory,
 * or the root of the filesystem when the working directory is not in it.
 *
 * @param start where to begin, in place of the working directory.
 */
export function directoriesUp(environment: PathEnvironment, start = "."): string[] {
  const path = pathOf(environment)
  let directory = path.resolve(environment.cwd, start)
  const directories = [directory]
  while (!isHome(environment, directory)) {
    const parent = path.dirname(directory)
    if (parent === directory) {
      break
    }
    directory = parent
    directories.push(directory)
  }
  return directories
}

/** The path of an entry of a directory, with the separator of the system. */
export function entryOf(environment: PathEnvironment, directory: string, name: string): string {
  return pathOf(environment).join(directory, name)
}

/** Tells whether a directory is the home directory, even when a symbolic link leads to either. */
function isHome(environment: PathEnvironment, directory: string): boolean {
  const normalize = (path: string) => {
    const real = environment.realPath(pathOf(environment).resolve(path))
    return environment.platform === "win32" ? real.toLowerCase() : real
  }
  return normalize(directory) === normalize(homeDirectory(environment))
}

/**
 * Returns the directory of each scope. `projectDir` is the value of `--project-dir`: the directory
 * that holds `.postuisql`, used as it is instead of searching. It throws when that directory does
 * not exist.
 */
export function configLocations(
  environment: PathEnvironment,
  projectDir?: string,
): ConfigLocations {
  const user = userDirectory(environment)
  const path = pathOf(environment)
  // The home directory only has a user scope: the same files must not be read as both.
  const inside = (directory: string) =>
    isHome(environment, directory) ? undefined : path.join(directory, configDirectoryName)
  if (projectDir === undefined) {
    const found = findRepositoryDirectory(environment)
    return { user, repo: found ?? inside(path.resolve(environment.cwd)) }
  }
  const project = path.resolve(environment.cwd, projectDir)
  if (!environment.isDirectory(project)) {
    throw new Error(
      `The project directory ${project} does not exist. Check the path given to --project-dir.`,
    )
  }
  return { user, repo: inside(project) }
}
