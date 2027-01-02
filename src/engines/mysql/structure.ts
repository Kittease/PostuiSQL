// How MySQL changes its tables.
import { createStructure } from "./create-structure.ts"
import { mysqlDialect } from "./dialect.ts"

/** `Engine.structure` of MySQL. */
export const mysqlStructure = createStructure({ dialect: mysqlDialect, isMariaDb: false })
