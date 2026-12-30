// The command that opens a report.
import type { Command } from "../command-line/registry.ts"
import type { App } from "../panel.ts"
import { openReportNamed } from "./report.ts"

/** `:report`, from any panel. */
export function reportCommands(app: App): readonly Command[] {
  return [
    {
      name: "report",
      argument: "[name]",
      description: "open a report, or choose one",
      run: (name) => app.run(() => openReportNamed(app, name)),
    },
  ]
}
