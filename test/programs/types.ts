// Reads and writes values through the type codecs, and prints the results.
// `test/types-native.test.ts` runs it with Node and as a native executable.
import { createTypeRegistry, InvalidValueError } from "../../src/pg/types/index.ts"

const types = createTypeRegistry()
types.define({
  kind: "enum",
  oid: 90_000,
  arrayOid: 90_001,
  name: "status",
  labels: ["new", "paid"],
})
types.define({ kind: "domain", oid: 90_002, arrayOid: 90_003, name: "age", baseOid: 21 })
types.define({ kind: "other", oid: 90_004, arrayOid: 90_005, name: "address", delimiter: ";" })

const inputs: [oid: number, inputs: string[]][] = [
  [16, ["t", " Yes ", "off", "maybe"]],
  [17, ["\\xDE ad", "", "deadbeef", "\\x0"]],
  [20, ["9223372036854775807", "-9223372036854775808", "9223372036854775808", "abc"]],
  [21, ["-0", "+007", "32768"]],
  [25, ["", "👩‍👩‍👧 é \\", "a\0b"]],
  [
    114,
    ['{"n": 12345678901234567890, "é": [1.5e3, null, true, "\\u00e9"]}', "{a: 1}", "[1,]", "01"],
  ],
  [114, ["", "null", '"a\nb"', "[1] 2", "  [ ]  "]],
  [700, ["3.4028235e38", "1e39", "1e-45", "1e-46", "-.5"]],
  [701, ["1.7976931348623157e308", "-1e309", "5e-324", "1e-400", "0e999", "NaN"]],
  [1082, ["2024-2-29", "2026-02-29", "0001-02-29 bc", "today", "01/02/2026"]],
  [1083, ["9:30", "13:45:30.500", "24:00", "24:01"]],
  [1114, ["2026-12-30T9:05", "2026-12-30 13:45+02", "infinity"]],
  [1184, ["2026-12-30 13:45:30Z", "2026-12-30 13:45 +0530", "2026-12-30 13:45 Europe/Paris", "x"]],
  [1186, ["1 year 2 mons -3 days 04:05:06.789", "P1Y2M3DT4H5M6S", "1 04:05", "1 dya", "1 2 3"]],
  [1700, ["+0012345678901234567890.10", ".5", "-0.00", "1E3", "1,5"]],
  [2950, ["{A0EEBC99-9C0B-4EF8-BB6D-6BB9BD380A11}", "abc"]],
  [1007, [" { 1 , null , +3 } ", "[0:1]={-1,NULL}", "{{1,2},{3}}", "{{1},{x}}", "{}", "1"]],
  [
    1009,
    ['{NULL,"NULL","",a b,"c,d","e\\"f","g\\\\h",{}}', '{NULL,"NULL","",a b,"c,d","e\\"f",é}'],
  ],
  [1020, ["{(1,1),(0,0);(3,3),(2,2)}"]],
  [90_000, ["new", "old"]],
  [90_001, ["{new,NULL}", "{old}"]],
  [90_002, ["042", "x"]],
  [90_003, ["{042}", "{x}"]],
  [90_005, ['{"(a,\\"b c\\")";(d)}']],
  [99_999, ["(raw)"]],
]

for (const [oid, texts] of inputs) {
  const codec = types.codec(oid)
  console.log(codec.typeName, codec.kind)
  for (const text of texts) {
    console.log(" ", JSON.stringify(codec.decode(text)))
    try {
      console.log("  =", JSON.stringify(codec.encode(text)))
    } catch (error) {
      if (error instanceof InvalidValueError) {
        console.log("  !", error.name, error.typeName, error.message)
      } else {
        console.log("  ! unexpected error")
      }
    }
  }
}
