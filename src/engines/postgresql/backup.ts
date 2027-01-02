// Backups of PostgreSQL, which `pg_dump` makes and `pg_restore` reads again. "Each engine" and "The
// tool", in the section "Backups" of `docs/spec.md`, have the rules.
import { basename, dirname, join, resolve } from "node:path"
import { createWholeFile } from "../../config/backup-file.ts"
import { findTool, runBackupTool, type ToolRun, type WantedTool } from "../../config/backup-tool.ts"
import {
  type BackupOptions,
  type BackupService,
  type ConnectionTarget,
  RefusedError,
  type RequestOptions,
} from "../../core/index.ts"
import { isLocalSocket } from "../../pg/socket.ts"

/** Where the programs of PostgreSQL usually are, besides `PATH`. */
const usualFolders = [
  "/opt/homebrew/opt/libpq/bin",
  "/opt/homebrew/opt/postgresql@*/bin",
  "/usr/local/opt/libpq/bin",
  "/usr/local/opt/postgresql@*/bin",
  "/Applications/Postgres.app/Contents/Versions/*/bin",
  "/Library/PostgreSQL/*/bin",
  "/usr/lib/postgresql/*/bin",
  "/usr/pgsql-*/bin",
  "C:\\Program Files\\PostgreSQL\\*\\bin",
]

/** The first version whose libpq can trust the authorities of the system. */
const systemAuthoritiesMajor = 16

/** The first version whose libpq knows `PGCHANNELBINDING`. An older one ignores it. */
const channelBindingMajor = 13

/**
 * A file that is not there: the programs run in a folder that only has the backup. libpq reads files of
 * the home directory when nobody names others, and they would change who connects, and how.
 */
const noFile = "none"

/**
 * What a program of PostgreSQL receives to connect as we do, without the password. Throws a
 * `RefusedError` when it cannot check the server as the target asks.
 */
export function connectionVariables(target: ConnectionTarget): Record<string, string> {
  const { host, port, user, database, sslRootCert, channelBinding } = target
  // As for us, a Unix socket is never encrypted.
  const mode = isLocalSocket(target) ? "disable" : target.sslMode
  const checks = mode === "verify-full" || mode === "verify-ca"
  // Without a check, libpq must not find authorities by itself. `require` would then refuse a
  // certificate that we accept, and `prefer` would go on without encryption.
  let authorities = noFile
  if (sslRootCert !== null && sslRootCert !== "system" && (checks || mode === "require")) {
    // It runs in another folder.
    authorities = resolve(sslRootCert)
  } else if (mode === "verify-full") {
    authorities = "system"
  } else if (mode === "verify-ca") {
    throw new RefusedError(
      "With sslmode=verify-ca, pg_dump cannot use the certificate authorities of this computer. Give the certificate file of the authority as sslrootcert, or choose sslmode=verify-full.",
    )
  }
  const variables: Record<string, string> = {
    PGHOST: host,
    PGPORT: String(port),
    PGUSER: user,
    PGDATABASE: database,
    PGSSLMODE: mode,
    PGSSLROOTCERT: authorities,
    PGSSLCERT: noFile,
    PGPASSFILE: noFile,
    // With a ticket of Kerberos, libpq would use this encryption instead, and check no certificate.
    PGGSSENCMODE: "disable",
    PGCONNECT_TIMEOUT: "60",
  }
  if (channelBinding !== undefined) {
    variables.PGCHANNELBINDING = channelBinding
  }
  return variables
}

function wantedTool(
  name: string,
  major: number,
  target: ConnectionTarget,
  advice: string,
): WantedTool {
  return {
    name,
    folders: usualFolders,
    // The `pg_dump` of Debian chooses a version by itself, and not the same one without a host.
    variables: { PGHOST: target.host },
    readVersion: (printed) => /^\w+ \(PostgreSQL\) (\d[\d.]*)/.exec(printed)?.[1] ?? null,
    isRecent: (version) => Number.parseInt(version, 10) >= major,
    advice,
  }
}

/** The program that reads what a `pg_dump` wrote: the one beside it. */
function restoreBeside(dump: string): string {
  return join(dirname(dump), process.platform === "win32" ? "pg_restore.exe" : "pg_restore")
}

/**
 * Reads a backup to its end, and rejects when a part is missing or damaged. Its list alone is no proof:
 * `pg_restore --list` accepts a file that was cut.
 */
export async function checkBackup(
  target: ConnectionTarget,
  dump: string,
  file: string,
  signal?: AbortSignal,
): Promise<void> {
  await runBackupTool({
    program: restoreBeside(dump),
    // With the path of a file, it connects to nothing.
    args: [`--file=${process.platform === "win32" ? "NUL" : "/dev/null"}`, basename(file)],
    variables: { PGHOST: target.host },
    password: null,
    folder: dirname(file),
    signal,
  })
}

/** Runs `pg_dump`. Behind a lock, it only speaks of the time limit of a statement: we add the reason. */
async function dumpTo(run: ToolRun): Promise<string> {
  try {
    return await runBackupTool(run)
  } catch (error) {
    if (error instanceof Error && /due to \w+ timeout[\s\S]*LOCK TABLE/.test(error.message)) {
      throw new Error(
        `${error.message}\nA table stayed locked for too long. Try again once the statement or the transaction that locks it has ended.`,
      )
    }
    throw error
  }
}

/** Creates the service that backs up databases of PostgreSQL. It looks for no program yet. */
export function createBackupService(lockLimitMs = 60_000): BackupService {
  return {
    prepare: async (
      { target, server },
      { kind, schemas, tool },
      { signal }: RequestOptions = {},
    ) => {
      if (kind !== "complete") {
        throw new RefusedError(
          "PostuiSQL can only make a complete backup of a PostgreSQL database.",
        )
      }
      const variables = connectionVariables(target)
      // `pg_dump` refuses a server that is newer than itself.
      let major = Math.floor(server.versionNumber / 10_000)
      if (variables.PGSSLROOTCERT === "system") {
        major = Math.max(major, systemAuthoritiesMajor)
      }
      if (target.channelBinding !== undefined) {
        major = Math.max(major, channelBindingMajor)
      }
      const advice = `Install the client programs of PostgreSQL ${major} or later.`
      const dump = await findTool(wantedTool("pg_dump", major, target, advice), tool, signal)
      const dumpMajor = Number.parseInt(dump.version, 10)
      // Before the backup, which can take long.
      const beside = "It has to be beside pg_dump, to check the backup."
      await findTool(
        wantedTool("pg_restore", dumpMajor, target, beside),
        restoreBeside(dump.path),
        signal,
      )
      return {
        target,
        kind,
        madeBy: `pg_dump ${dump.version}`,
        tool: dump.path,
        schemas,
        extension: ".dump",
        warnings: [],
      }
    },
    write: async (plan, password, path, { signal, onProgress, onWarning }: BackupOptions = {}) => {
      const { target, schemas } = plan
      const program = plan.tool ?? "pg_dump"
      let said = ""
      await createWholeFile(
        path,
        async (file) => {
          said = await dumpTo({
            program,
            args: [
              "--format=custom",
              // Its folder is the current one, since its path can have any character.
              `--file=${basename(file)}`,
              "--no-password",
              `--lock-wait-timeout=${lockLimitMs}`,
              // Otherwise a schema that is missing beside another one would only be left out.
              "--strict-names",
              // A pattern, which quotes make a name.
              ...schemas.map((schema) => `--schema="${schema.replaceAll('"', '""')}"`),
            ],
            variables: connectionVariables(target),
            password: password === null ? null : { variable: "PGPASSWORD", value: password },
            folder: dirname(file),
            signal,
          })
          await checkBackup(target, program, file, signal)
        },
        { signal, onProgress },
      )
      if (said !== "") {
        onWarning?.(said)
      }
    },
  }
}
