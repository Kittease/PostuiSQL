// The numbers that stand for the types of MySQL and MariaDB, where PostgreSQL has its OIDs. They are
// the codes of the protocol, apart from the two kinds of type that the code alone does not tell.

/** A type as a literal is written for it. */
export type TypeClass =
  "boolean" | "integer" | "decimal" | "float" | "bit" | "bytes" | "json" | "text"

/** `TINYINT(1)`, which is what `BOOLEAN` is. Its code is that of any `TINYINT`. */
export const booleanType = 0x101

/**
 * The number of a type that holds bytes, such as `BLOB` and `VARBINARY`. Its code is also that of a
 * text, such as `TEXT` and `VARCHAR`: only the character set tells them apart.
 */
export function bytesType(code: number): number {
  return 0x200 + code
}

const classes: ReadonlyMap<number, TypeClass> = new Map<number, TypeClass>([
  [booleanType, "boolean"],
  [1, "integer"], // TINYINT
  [2, "integer"], // SMALLINT
  [3, "integer"], // INT
  [8, "integer"], // BIGINT
  [9, "integer"], // MEDIUMINT
  [13, "integer"], // YEAR
  [4, "float"],
  [5, "float"], // DOUBLE
  [16, "bit"],
  [245, "json"],
  [246, "decimal"],
])

/** How a literal of a type is written. A type that is not known, such as 0, is a text. */
export function classOf(typeOid: number): TypeClass {
  return typeOid >= 0x200 ? "bytes" : (classes.get(typeOid) ?? "text")
}
