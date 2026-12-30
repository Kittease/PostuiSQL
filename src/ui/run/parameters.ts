// Asks for the values of the `:name` parameters of statements before they run. The `-- @param`
// lines at the top of the text give their types and defaults.
import { parseSnippetHeader } from "../../config/snippet-header.ts"
import type { Connection, SnippetParam, TypeDefinition } from "../../core/index.ts"
import { createTypeRegistry, InvalidValueError, type TypeRegistry } from "../../pg/types/index.ts"
import { namedParameters } from "../../sql/parameters.ts"
import type { Statement } from "../../sql/statements.ts"
import {
  type FormField,
  type FormValues,
  form,
  type Option,
  type Validate,
} from "../components/dialog.ts"
import type { App } from "../panel.ts"
import { excerptOf } from "./report.ts"

/**
 * Asks for the value of each parameter, once whatever the number of times it is written. Gives null
 * when the user cancels. The values are by name. Without parameters, nothing is asked.
 *
 * @param text the whole text the statements come from, for its `-- @param` lines.
 * @param from where the text they were split from starts in it.
 */
export async function askParameters(
  app: App,
  connection: Connection,
  text: string,
  statements: readonly Statement[],
  from: number,
): Promise<FormValues | null> {
  const concerned = statements.filter((statement) => namedParameters(statement.text).length > 0)
  const names = new Set(concerned.flatMap((statement) => namedParameters(statement.text)))
  if (names.size === 0) {
    return {}
  }
  const { parameters } = app.state
  parameters.asked = { text, statements, from }
  const declared = parseSnippetHeader(text).metadata.params
  const params = [...names].map(
    (name): SnippetParam =>
      declared.find((param) => param.name === name) ?? { name, type: null, defaultValue: null },
  )
  const registry = createTypeRegistry(connection.types)
  const left = concerned.length - 1
  const values = await form(app, {
    title: params.length === 1 ? "Parameter" : "Parameters",
    message:
      excerptOf(concerned.at(0)?.text ?? "") +
      (left === 0 ? "" : `\nAnd ${left} more ${left === 1 ? "statement" : "statements"}.`),
    fields: params.map((param) =>
      fieldOf(
        param,
        parameters.values.get(keyOf(param)) ?? param.defaultValue ?? "",
        registry,
        connection.types,
      ),
    ),
  })
  if (values !== null) {
    for (const param of params) {
      parameters.values.set(keyOf(param), values[param.name] ?? "")
    }
  }
  return values
}

/**
 * What a value is remembered under. A parameter declared in another way, such as with a new
 * default, is another parameter: it starts from its own default.
 */
function keyOf({ name, type, defaultValue }: SnippetParam): string {
  return JSON.stringify([name, type, defaultValue])
}

const booleans: readonly Option[] = [
  { value: "true", label: "true" },
  { value: "false", label: "false" },
]

/** The field that asks for a parameter, with the value it starts from. */
function fieldOf(
  { name, type, defaultValue }: SnippetParam,
  start: string,
  registry: TypeRegistry,
  types: readonly TypeDefinition[],
): FormField {
  const label = type === null ? name : `${name} (${type})`
  // The server checks a type that is not known here.
  const oid = type === null ? null : registry.oid(type)
  const codec = oid === null ? null : registry.codec(oid)
  const definition = types.find((candidate) => candidate.oid === oid)
  const options =
    codec?.kind === "boolean"
      ? booleans
      : definition?.kind === "enum"
        ? definition.labels.map((value): Option => ({ value, label: value }))
        : []
  // Another start would be replaced by the first option without a word.
  if (options.length > 0 && (start === "" || options.some(({ value }) => value === start))) {
    return { name, label, kind: "choice", options, value: start }
  }
  const validate: Validate = (value) => {
    try {
      codec?.encode(value)
      return null
    } catch (error) {
      if (error instanceof InvalidValueError) {
        return error.message
      }
      throw error
    }
  }
  // Empty text is a value, but most often a field that was forgotten: it has to be declared.
  const required = codec?.kind !== "text" && defaultValue !== ""
  return { name, label, value: start, required, validate }
}
