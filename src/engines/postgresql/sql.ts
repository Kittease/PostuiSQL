// The functions of `src/sql` for PostgreSQL, with its dialect given.
import type { CatalogSnapshot } from "../../core/index.ts"
import * as completion from "../../sql/complete.ts"
import * as edited from "../../sql/edited-tokens.ts"
import * as format from "../../sql/format.ts"
import * as parameters from "../../sql/parameters.ts"
import * as relations from "../../sql/relations-read.ts"
import * as rewriter from "../../sql/rewrite.ts"
import * as statements from "../../sql/statements.ts"
import * as tokenizer from "../../sql/tokenizer.ts"
import { postgresqlDialect } from "./dialect.ts"

/** `tokenize` of `src/sql`, for PostgreSQL. */
export function tokenize(sql: string): tokenizer.Token[] {
  return tokenizer.tokenize(sql, postgresqlDialect)
}

/** `EditedTokens` of `src/sql`, for PostgreSQL. */
export class EditedTokens extends edited.EditedTokens {
  constructor() {
    super(postgresqlDialect)
  }
}

/** `splitStatements` of `src/sql`, for PostgreSQL. */
export function splitStatements(sql: string): statements.Statement[] {
  return statements.splitStatements(sql, postgresqlDialect)
}

/** `statementAt` of `src/sql`, for PostgreSQL. */
export function statementAt(sql: string, offset: number): statements.Statement | undefined {
  return statements.statementAt(sql, offset, postgresqlDialect)
}

/** `relationsRead` of `src/sql`, for PostgreSQL. */
export function relationsRead(sql: string): string[][] {
  return relations.relationsRead(sql, postgresqlDialect)
}

/** `bindNamedParameters` of `src/sql`, for PostgreSQL. */
export function bindNamedParameters(sql: string): parameters.BoundSql {
  return parameters.bindNamedParameters(sql, postgresqlDialect)
}

/** `positionBeforeBinding` of `src/sql`, for PostgreSQL. */
export function positionBeforeBinding(sql: string, position: number): number {
  return parameters.positionBeforeBinding(sql, position, postgresqlDialect)
}

/** `messageBeforeBinding` of `src/sql`, for PostgreSQL. */
export function messageBeforeBinding(
  message: string,
  bound: Pick<parameters.BoundSql, "names" | "positional">,
): string {
  return parameters.messageBeforeBinding(message, bound, postgresqlDialect)
}

/** `namedParameters` of `src/sql`, for PostgreSQL. */
export function namedParameters(sql: string): string[] {
  return parameters.namedParameters(sql, postgresqlDialect)
}

/** `formatSql` of `src/sql`, for PostgreSQL. */
export function formatSql(sql: string): string {
  return format.formatSql(sql, postgresqlDialect)
}

/** `formatLines` of `src/sql`, for PostgreSQL. */
export function formatLines(sql: string, first: number, last: number): string {
  return format.formatLines(sql, first, last, postgresqlDialect)
}

/** `complete` of `src/sql`, for PostgreSQL. */
export function complete(
  sql: string,
  cursor: number,
  catalog: CatalogSnapshot | null,
  tokens: readonly tokenizer.Token[] = tokenize(sql),
): completion.Completion {
  return completion.complete(sql, cursor, catalog, postgresqlDialect, tokens)
}

/** `readFilters` of `src/sql`, for PostgreSQL. */
export function readFilters(sql: string): rewriter.Filters | null {
  return rewriter.readFilters(sql, postgresqlDialect)
}

/** `conditionTexts` of `src/sql`, for PostgreSQL. */
export function conditionTexts(sql: string): readonly string[] {
  return rewriter.conditionTexts(sql, postgresqlDialect)
}

/** `conditionText` of `src/sql`, for PostgreSQL. */
export function conditionText(condition: rewriter.Condition): string {
  return rewriter.conditionText(condition, postgresqlDialect)
}

/** `addCondition` of `src/sql`, for PostgreSQL. */
export function addCondition(sql: string, condition: rewriter.Condition): string {
  return rewriter.addCondition(sql, condition, postgresqlDialect)
}

/** `replaceCondition` of `src/sql`, for PostgreSQL. */
export function replaceCondition(
  sql: string,
  index: number,
  condition: rewriter.Condition,
): string {
  return rewriter.replaceCondition(sql, index, condition, postgresqlDialect)
}

/** `removeCondition` of `src/sql`, for PostgreSQL. */
export function removeCondition(sql: string, index: number): string {
  return rewriter.removeCondition(sql, index, postgresqlDialect)
}

/** `addSort` of `src/sql`, for PostgreSQL. */
export function addSort(sql: string, sort: rewriter.Sort): string {
  return rewriter.addSort(sql, sort, postgresqlDialect)
}

/** `replaceSort` of `src/sql`, for PostgreSQL. */
export function replaceSort(sql: string, index: number, sort: rewriter.Sort): string {
  return rewriter.replaceSort(sql, index, sort, postgresqlDialect)
}

/** `removeSort` of `src/sql`, for PostgreSQL. */
export function removeSort(sql: string, index: number): string {
  return rewriter.removeSort(sql, index, postgresqlDialect)
}

/** `clearFilters` of `src/sql`, for PostgreSQL. */
export function clearFilters(sql: string): string {
  return rewriter.clearFilters(sql, postgresqlDialect)
}
