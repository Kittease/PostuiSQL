// The command that filters the rows by a condition written in SQL.
import type { Command } from "../command-line/registry.ts"
import type { App } from "../panel.ts"
import { filterWhere } from "./filter.ts"

/** After the commands that run and copy. */
export const order = 45

/** `:where`, from any panel. */
export function filterCommands(app: App): readonly Command[] {
  return [
    {
      name: "where",
      argument: "<condition>",
      description: "keep the rows that match an SQL condition",
      run: (condition) => filterWhere(app, condition),
    },
  ]
}
