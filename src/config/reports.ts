// Dashboards: the `.toml` files of `reports/` in the configuration directory of each scope.
import {
  type ConfigProblem,
  endWithLineBreak,
  type Loaded,
  type Report,
  type ReportBlock,
  type Scope,
  type ScopedRef,
  type ScopedStore,
} from "../core/index.ts"
import type { ConfigLocations } from "./paths.ts"
import { parseReport, patchReport } from "./report-format.ts"
import { createScopedFiles, type FileContent, type FileKind } from "./scoped-files.ts"
import { snippetFiles } from "./snippets.ts"
import { TomlError } from "./toml/parse.ts"

/**
 * The report files of both scopes. Nothing is kept in memory.
 *
 * `list` returns the reports of the repository, then those of the user, each sorted by name. A
 * file that cannot be read is only in the problems. A block with a mistake is reported and left
 * out; one whose snippet does not exist, in either scope, is reported and stays.
 *
 * `save` rewrites only what changed, so comments and blocks with a mistake stay in the file. It
 * refuses a report that could not be read back, and never replaces a file it cannot read.
 */
export interface ReportStore extends ScopedStore<Report> {
  /** Reads one report again. Null when it does not exist, or cannot be read. */
  read(ref: ScopedRef): Promise<Loaded<Report | null>>
}

/** Where reports are kept. */
export const reportFiles: FileKind = {
  folder: "reports",
  extension: ".toml",
  noun: "report",
  nested: false,
}

/** Opens the reports of the given configuration directories, which may not exist yet. */
export function createReportStore(locations: ConfigLocations): ReportStore {
  const files = createScopedFiles(locations, reportFiles)
  const queries = createScopedFiles(locations, snippetFiles)

  /** The names of the snippets a block can use. The snippet store reports what it cannot read. */
  function snippetNames(): ReadonlySet<string> {
    return new Set([...queries.names("repo", []), ...queries.names("user", [])])
  }

  return {
    async list() {
      const value: Report[] = []
      const problems: ConfigProblem[] = []
      const snippets = snippetNames()
      for (const { scope, name, content } of files.readAll(problems)) {
        const read = readReport(scope, name, content, snippets)
        problems.push(...read.problems)
        if (read.value !== null) {
          value.push(read.value)
        }
      }
      return { value, problems }
    },

    async read({ scope, name }) {
      return readReport(scope, name, files.read(scope, name), snippetNames())
    },

    async save(report) {
      const { file, text, problem } = files.read(report.scope, report.name)
      if (problem !== null) {
        throw new Error(problem.message)
      }
      const before = text ?? ""
      const after = changedText(before, report, file)
      files.write(report.scope, report.name, after === before ? before : endWithLineBreak(after))
    },

    async rename(ref, name) {
      files.rename(ref.scope, ref.name, name)
    },

    async remove({ scope, name }) {
      files.remove(scope, name)
    },
  }
}

function readReport(
  scope: Scope,
  name: string,
  { file, text, problem }: FileContent,
  snippets: ReadonlySet<string>,
): Loaded<Report | null> {
  if (text === null) {
    return { value: null, problems: problem === null ? [] : [problem] }
  }
  try {
    return parseReport({ scope, name }, text, file, snippets)
  } catch (error) {
    if (!(error instanceof TomlError)) {
      throw error
    }
    const message = `${error.message} The report cannot be opened until this is corrected.`
    return { value: null, problems: [{ file, line: error.line, key: null, message }] }
  }
}

function changedText(text: string, report: Report, file: string): string {
  try {
    return patchReport(text, report, file)
  } catch (error) {
    if (!(error instanceof TomlError)) {
      throw error
    }
    throw new Error(`${error.message} Correct the file before you save this report.`, {
      cause: error,
    })
  }
}

/** A block and the cells it takes in its row. */
export interface PlacedBlock {
  readonly block: ReportBlock
  readonly width: number
}

/**
 * Arranges blocks in rows, from top to bottom. A row number that no block has takes no space. The
 * widths of a row are in proportion to those of the blocks and always add up to `width`, a whole
 * number of cells. No block gets less than one cell, unless there are more blocks than cells.
 */
export function reportRows(blocks: readonly ReportBlock[], width: number): PlacedBlock[][] {
  const numbers = [...new Set(blocks.map((block) => block.row))].sort((a, b) => a - b)
  return numbers.map((number) => {
    const row = blocks.filter((block) => block.row === number)
    const total = row.reduce((sum, block) => sum + block.width, 0)
    let shares = 0
    let start = 0
    return row.map((block, index) => {
      // Rounding where a block ends, not how wide it is, leaves no cell over at the end.
      shares += block.width
      const ideal = Math.round((width * shares) / total)
      const latest = width - (row.length - index - 1)
      const end = Math.max(start, Math.min(latest, Math.max(ideal, start + 1)))
      const placed: PlacedBlock = { block, width: end - start }
      start = end
      return placed
    })
  })
}
