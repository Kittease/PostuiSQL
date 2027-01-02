import type { BackupOptions, BackupPlan, BackupRequest, BackupService } from "../backup.ts"
import type { Connection, RequestOptions } from "../connection.ts"
import { Gate } from "./gate.ts"
import type { FakeFiles } from "./system.ts"

/** A backup that was made, with the password that it was given. */
export interface FakeBackup {
  readonly plan: BackupPlan
  readonly password: string | null
  readonly path: string
}

/**
 * Backups that are texts in `FakeFiles`. `pause` and `failNext` work on `prepare` and on `write`: a
 * test sees the progress of a backup while it is paused.
 */
export class FakeBackups extends Gate implements BackupService {
  /** What `prepare` was asked, in order. */
  readonly requests: BackupRequest[] = []
  /** The backups that were made, in order. */
  readonly written: FakeBackup[] = []
  /** What makes the next backups. Null for an engine that needs no program. */
  tool: string | null = "/usr/bin/pg_dump"
  madeBy = "pg_dump 18.6"
  extension = ".dump"
  /** The warnings of the next plans. */
  warnings: readonly string[] = []
  /** What the program says of the next backups, or null. */
  said: string | null = null
  /** The size of each backup. */
  bytes = 13_000_000
  private readonly files: FakeFiles

  constructor(files: FakeFiles) {
    super()
    this.files = files
  }

  async prepare(
    connection: Connection,
    request: BackupRequest,
    options: RequestOptions = {},
  ): Promise<BackupPlan> {
    this.requests.push(request)
    await this.pass(options.signal)
    return {
      target: connection.target,
      kind: request.kind,
      madeBy: this.madeBy,
      tool: request.tool ?? this.tool,
      schemas: request.schemas,
      extension: this.extension,
      warnings: this.warnings,
    }
  }

  async write(
    plan: BackupPlan,
    password: string | null,
    path: string,
    { signal, onProgress, onWarning }: BackupOptions = {},
  ): Promise<void> {
    if (this.files.contents.has(path)) {
      throw new Error(`${path} is already there, and a backup never replaces a file.`)
    }
    onProgress?.(Math.round(this.bytes / 2))
    await this.pass(signal)
    this.files.contents.set(path, `backup of ${plan.target.database}`)
    this.written.push({ plan, password, path })
    if (this.said !== null) {
      onWarning?.(this.said)
    }
    onProgress?.(this.bytes)
  }
}
