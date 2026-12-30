// The names of types as a user writes them: `int`, `varchar(20)`, `Order_Status[]`.

/** The other names that SQL has for built-in types. */
const aliases: ReadonlyMap<string, string> = new Map([
  ["bool", "boolean"],
  ["int", "integer"],
  ["int2", "smallint"],
  ["int4", "integer"],
  ["int8", "bigint"],
  ["decimal", "numeric"],
  ["dec", "numeric"],
  ["float", "double precision"],
  ["float4", "real"],
  ["float8", "double precision"],
  ["character", "char"],
  ["bpchar", "char"],
  ["character varying", "varchar"],
  ["char varying", "varchar"],
  ["varbit", "bit varying"],
  ["timestamp without time zone", "timestamp"],
  ["timestamp with time zone", "timestamptz"],
  ["time without time zone", "time"],
  ["time with time zone", "timetz"],
])

/** The name of a type, as a registry knows it. */
export interface TypeName {
  /** In lower case outside quotes, without a length or a precision. */
  readonly name: string
  /** Whether it is an array of that type. */
  readonly array: boolean
}

/** Reads the name of a type written as in SQL. */
export function readTypeName(text: string): TypeName {
  const plain = text
    .replace(/"(?:[^"]|"")*"|[^"]+/g, (part) =>
      part.startsWith('"')
        ? part
        : part
            .toLowerCase()
            .replace(/\([^)]*\)/g, " ")
            .replace(/\s+/g, " "),
    )
    .trim()
  const element = plain.replace(/(?: ?\[\d*\])+$/, "").replace(/ array$/, "")
  const name = element.replace(/^pg_catalog\./, "")
  return { name: aliases.get(name) ?? name, array: element !== plain }
}
