// The types of MariaDB: those of MySQL, with JSON as a text and a few more.
import { createTypes } from "../mysql/types.ts"

/** `Engine.types` of MariaDB. */
export const mariadbTypes = createTypes(false, true)
