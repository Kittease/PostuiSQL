// How MariaDB changes its tables, which is nearly how MySQL does.
import { createStructure } from "../mysql/create-structure.ts"
import { mariadbDialect } from "./dialect.ts"

/** `Engine.structure` of MariaDB. */
export const mariadbStructure = createStructure({ dialect: mariadbDialect, isMariaDb: true })
