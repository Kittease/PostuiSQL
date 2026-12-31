import assert from "node:assert/strict"
import { test } from "node:test"
import { createTypeRegistry } from "../../engines/postgresql/types.ts"
import { fieldTypeName, shortTypeName } from "./type-names.ts"

test("the long names of the standard are shortened, with their size and their brackets", () => {
  for (const [long, short] of [
    ["timestamp with time zone", "timestamptz"],
    ["timestamp(3) with time zone", "timestamptz(3)"],
    ["timestamp without time zone[]", "timestamp[]"],
    ["time(0) with time zone", "timetz(0)"],
    ["time without time zone", "time"],
    ["character varying(20)[]", "varchar(20)[]"],
    ["character varying", "varchar"],
    ["character(3)", "char(3)"],
    ["character[]", "char[]"],
    ["numeric(10,2)", "numeric(10,2)"],
    ["double precision", "double precision"],
    ["characters", "characters"],
    ['"timestamp with time zone"', '"timestamp with time zone"'],
    ["public.email_address", "public.email_address"],
  ] as const) {
    assert.equal(shortTypeName(long), short)
  }
})

test("the type of a result column has the length or the precision of its modifier", () => {
  const types = createTypeRegistry([
    { kind: "enum", oid: 16400, name: "mood", arrayOid: 16401, labels: ["good"] },
  ])
  for (const [typeOid, typeModifier, name] of [
    [1700, 655366, "numeric(10,2)"],
    [1700, 655364, "numeric(10,0)"],
    // numeric(3,-2): the scale is negative.
    [1700, ((3 << 16) | (-2 & 0x7ff)) + 4, "numeric(3,-2)"],
    [1700, -1, "numeric"],
    [1231, 655366, "numeric(10,2)[]"],
    [1043, 24, "varchar(20)"],
    [1042, 7, "char(3)"],
    [1184, 3, "timestamptz(3)"],
    [1562, 5, "bit varying(5)"],
    [20, -1, "bigint"],
    // Its modifier is not decoded: the name is still right.
    [1186, 2147418112, "interval"],
    [16400, -1, "mood"],
    [16401, -1, "mood[]"],
  ] as const) {
    const field = { name: "x", typeOid, typeModifier, tableOid: 0, columnNumber: 0 }
    assert.equal(fieldTypeName(field, types), name)
  }
})
