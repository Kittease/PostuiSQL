// The review of a queue for MySQL: it says before anything runs which changes cannot be undone.
import assert from "node:assert/strict"
import { test } from "node:test"
import type { Change, ChangeCatalog, Relation } from "../../../src/core/index.ts"
import { Review } from "../../../src/ui/review/review.ts"
import { openUiTest } from "../../helpers/ui.ts"
import { engineFor } from "./subject.ts"

function table(name: string, withoutRollback: string | null): Relation {
  return {
    oid: name.length,
    kind: "table",
    estimatedRows: null,
    columns: [],
    primaryKey: { name: "PRIMARY", columns: ["id"] },
    uniqueKeys: [],
    rowSecurity: { enabled: false, forced: false, policies: [] },
    schema: "shop",
    name,
    withoutRollback,
  }
}

const catalog: ChangeCatalog = {
  relations: [table("people", null), table("logs", "MyISAM")],
  foreignKeys: [],
}

const remove = (name: string): Change => ({
  kind: "delete",
  id: name,
  relation: { schema: "shop", name },
  key: [{ column: "id", value: "1" }],
  original: [],
})

for (const isMariaDb of [false, true]) {
  for (const [columns, rows] of [
    [80, 24],
    [160, 50],
  ] as const) {
    test(`${isMariaDb ? "MariaDB" : "MySQL"} at ${columns}x${rows}`, async () => {
      const ui = openUiTest({ columns, rows })
      await ui.settle()
      const review = async (changes: readonly Change[]) => {
        ui.update((state) => {
          state.review = new Review(changes, catalog, engineFor(isMariaDb), 1)
        })
        await ui.settle()
        return ui.screen().replace(/[│\s]+/g, " ")
      }
      const mixed = await review([remove("logs"), remove("people")])
      assert.match(
        mixed,
        /These changes are not all-or-nothing: MyISAM cannot undo what it wrote in shop\.logs\. If one of them fails, those already written there stay\./,
      )
      assert.match(
        mixed,
        /START TRANSACTION; .*DELETE FROM shop\.people .*DELETE FROM shop\.logs .*COMMIT;/,
      )
      assert.doesNotMatch(await review([remove("people")]), /all-or-nothing/)
    })
  }
}
