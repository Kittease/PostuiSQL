import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { type Codec, createTypeRegistry, type DecodedValue, InvalidValueError } from "./index.ts"

const registry = createTypeRegistry()

/** The OIDs used by the tests, by name. */
const oids = {
  boolean: 16,
  bytea: 17,
  name: 19,
  bigint: 20,
  smallint: 21,
  integer: 23,
  text: 25,
  json: 114,
  real: 700,
  "double precision": 701,
  char: 1042,
  varchar: 1043,
  date: 1082,
  time: 1083,
  timestamp: 1114,
  timestamptz: 1184,
  interval: 1186,
  numeric: 1700,
  uuid: 2950,
  jsonb: 3802,
  inet: 869,
  "bytea[]": 1001,
  "boolean[]": 1000,
  "integer[]": 1007,
  "text[]": 1009,
  "bigint[]": 1016,
  "box[]": 1020,
  "inet[]": 1041,
  "timestamptz[]": 1185,
  "numeric[]": 1231,
  "jsonb[]": 3807,
}
type TypeName = keyof typeof oids

function codecOf(name: TypeName): Codec {
  return registry.codec(oids[name])
}

function text(kind: "text" | "number" | "json" | "unknown" | "enum", value: string): DecodedValue {
  return { kind, text: value }
}

/** Asserts that the codec refuses the input, for this type and with this message. */
function refuses(codec: Codec, input: string, message: RegExp | string) {
  assert.throws(
    () => codec.encode(input),
    (error) => {
      assert.ok(error instanceof InvalidValueError)
      assert.equal(error.typeName, codec.typeName)
      if (typeof message === "string") {
        assert.equal(error.message, message)
      } else {
        assert.match(error.message, message)
      }
      return true
    },
    `${codec.typeName} accepts ${JSON.stringify(input)}`,
  )
}

/** Text as the server writes it: decoded to its kind, and encoded back to the same text. */
const serverTexts: Partial<Record<TypeName, string[]>> = {
  boolean: ["t", "f"],
  smallint: ["0", "-32768", "32767"],
  integer: ["0", "-2147483648", "2147483647"],
  bigint: ["0", "9007199254740993", "-9223372036854775808", "9223372036854775807"],
  numeric: [
    "0",
    "0.00",
    "-1234.5600",
    "12345678901234567890123456789.123456789",
    "NaN",
    "-Infinity",
  ],
  real: ["1.5", "-0", "3.4028235e+38", "1e-45", "Infinity", "NaN"],
  "double precision": ["2.25", "-0", "1.7976931348623157e+308", "5e-324", "1.5e-07", "-Infinity"],
  text: ["", " ", "NULL", "it's", 'a "b" \\N \\', "tab\there\nline 👩‍👩‍👧 é"],
  varchar: ["", "short"],
  char: ["FR", "a   "],
  name: ["orders"],
  json: ['{"b": 1,  "a": [true, null]}', "null", '"\\u00e9 \\\\ \\""', '{"n": 9007199254740993}'],
  jsonb: ["{}", "[]", '{"n": 12345678901234567890.10}'],
  date: ["2026-02-28", "0099-01-01", "4713-01-01 BC", "0001-02-29 BC", "5874897-12-31", "infinity"],
  time: ["00:00:00", "13:45:30.123456", "24:00:00"],
  timestamp: ["2026-02-28 13:45:30.123456", "4713-01-01 00:00:00 BC", "-infinity"],
  timestamptz: [
    "2026-02-28 13:45:30.123456+00",
    "2026-02-28 13:45:30-03:30",
    "1890-01-01 00:00:00+00:09:21",
    "0044-03-15 12:00:00+00 BC",
    "infinity",
  ],
  interval: [
    "00:00:00",
    "1 year 2 mons 3 days 04:05:06.789",
    "-1 years -2 days +03:04:05",
    "infinity",
  ],
  uuid: ["a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11"],
  bytea: ["\\x", "\\xdeadbeef"],
  "integer[]": ["{}", "{1,2,3}", "{NULL}", "{{1,2},{3,NULL}}", "{{{1}},{{2}}}", "[0:1]={-1,NULL}"],
  "bigint[]": ["{9223372036854775807,-9223372036854775808}"],
  "numeric[]": ["{12345678901234567890.10,NaN}"],
  "boolean[]": ["{t,f,NULL}"],
  "text[]": [
    '{NULL,"NULL","",a,"a b","c,d","e\\"f","g\\\\h","{}"," "}',
    '{"line\nbreak",é👩‍👩‍👧,it\'s}',
    '{{a,"b c"},{NULL,"\\\\"}}',
    "[2:3][0:0]={{a},{b}}",
  ],
  "bytea[]": ['{"\\\\x00ff",NULL}'],
  "timestamptz[]": ['{"2026-02-28 13:45:30+00",infinity}'],
  "jsonb[]": ['{"{\\"a\\": \\"b\\\\\\\\c\\"}","[1, 2]","null",NULL}'],
  "inet[]": ["{10.0.0.1,::1/128}"],
  "box[]": ["{(1,1),(0,0);(3,3),(2,2)}"],
}

describe("text written by the server", () => {
  for (const [name, texts] of Object.entries(serverTexts)) {
    test(`${name} is read and written back unchanged`, () => {
      const codec = codecOf(name as TypeName)
      assert.equal(codec.typeName, name)
      for (const value of texts) {
        assert.equal(codec.decode(value).kind, codec.kind, value)
        assert.equal(codec.encode(value), value)
      }
    })
  }
})

describe("decoding", () => {
  test("numbers keep their text, digit for digit", () => {
    for (const name of ["bigint", "numeric", "integer", "double precision"] as const) {
      const digits = "12345678901234567890.10"
      assert.deepEqual(codecOf(name).decode(digits), text("number", digits))
    }
  })

  test("a boolean is a boolean", () => {
    assert.deepEqual(codecOf("boolean").decode("t"), { kind: "boolean", value: true })
    assert.deepEqual(codecOf("boolean").decode("f"), { kind: "boolean", value: false })
  })

  test("bytea gives its digits and its size", () => {
    assert.deepEqual(codecOf("bytea").decode("\\x00ff"), { kind: "bytea", hex: "00ff", size: 2 })
    assert.deepEqual(codecOf("bytea").decode("\\x"), { kind: "bytea", hex: "", size: 0 })
  })

  test("arrays give their elements, decoded", () => {
    assert.deepEqual(codecOf("text[]").decode('{NULL,"NULL","","c,d","e\\"f","g\\\\h","{}"}'), {
      kind: "array",
      bounds: "",
      elements: [
        null,
        text("text", "NULL"),
        text("text", ""),
        text("text", "c,d"),
        text("text", 'e"f'),
        text("text", "g\\h"),
        text("text", "{}"),
      ],
    })
    assert.deepEqual(codecOf("boolean[]").decode("{t,NULL}"), {
      kind: "array",
      bounds: "",
      elements: [{ kind: "boolean", value: true }, null],
    })
    assert.deepEqual(codecOf("jsonb[]").decode('{"{\\"a\\": 1}"}'), {
      kind: "array",
      bounds: "",
      elements: [text("json", '{"a": 1}')],
    })
    assert.deepEqual(codecOf("text[]").decode("{}"), { kind: "array", bounds: "", elements: [] })
  })

  test("nested arrays and unusual bounds", () => {
    assert.deepEqual(codecOf("integer[]").decode("[0:1][5:5]={{1},{NULL}}"), {
      kind: "array",
      bounds: "[0:1][5:5]",
      elements: [
        { kind: "array", bounds: "", elements: [text("number", "1")] },
        { kind: "array", bounds: "", elements: [null] },
      ],
    })
  })

  test("the elements of box arrays are separated by semicolons", () => {
    assert.deepEqual(codecOf("box[]").decode("{(1,1),(0,0);(3,3),(2,2)}"), {
      kind: "array",
      bounds: "",
      elements: [text("text", "(1,1),(0,0)"), text("text", "(3,3),(2,2)")],
    })
  })

  test("text that does not look like its type comes back as unknown", () => {
    for (const [name, value] of [
      ["boolean", "maybe"],
      ["bytea", "abc\\000"],
      ["integer[]", "1,2"],
      ["integer[]", "{1,2"],
      ["text[]", "{a,{}}"],
    ] as const) {
      assert.deepEqual(codecOf(name).decode(value), text("unknown", value))
    }
  })

  test("an unknown type gives its raw text, flagged", () => {
    const codec = registry.codec(999_999)
    assert.equal(codec.kind, "unknown")
    assert.equal(codec.typeName, "type 999999")
    assert.deepEqual(codec.decode("(1,{a})"), text("unknown", "(1,{a})"))
    assert.equal(codec.encode(" (1,{a}) "), " (1,{a}) ")
  })
})

describe("encoding what a user types", () => {
  const accepted: Partial<Record<TypeName, [input: string, encoded: string][]>> = {
    boolean: [
      ["true", "t"],
      [" YES ", "t"],
      ["on", "t"],
      ["1", "t"],
      ["False", "f"],
      ["off", "f"],
      ["0", "f"],
    ],
    integer: [
      [" 42 ", "42"],
      ["+7", "7"],
      ["-007", "-7"],
      ["-0", "0"],
      ["000", "0"],
    ],
    bigint: [["0009223372036854775807", "9223372036854775807"]],
    numeric: [
      ["+007.50", "7.50"],
      [".5", "0.5"],
      ["5.", "5"],
      ["-0.00", "0.00"],
      ["1E3", "1e3"],
      ["nan", "NaN"],
      ["-inf", "-Infinity"],
    ],
    "double precision": [
      ["-.5", "-0.5"],
      ["0e999", "0e999"],
    ],
    date: [
      ["2026-1-5", "2026-01-05"],
      ["2024-02-29", "2024-02-29"],
      ["2026-01-05 ad", "2026-01-05"],
      ["0044-3-15 bc", "0044-03-15 BC"],
      ["Today", "today"],
    ],
    time: [
      ["9:30", "09:30:00"],
      ["13:45:30.500", "13:45:30.5"],
      ["23:59:60", "23:59:60"],
      ["now", "now"],
    ],
    timestamp: [
      ["2026-12-30", "2026-12-30 00:00:00"],
      ["2026-12-30T9:05", "2026-12-30 09:05:00"],
    ],
    timestamptz: [
      ["2026-12-30T13:45:30Z", "2026-12-30 13:45:30+00"],
      ["2026-12-30 13:45+0530", "2026-12-30 13:45:00+05:30"],
      ["2026-12-30 13:45 +1", "2026-12-30 13:45:00+01"],
      ["2026-12-30 13:45 Europe/Paris", "2026-12-30 13:45:00 Europe/Paris"],
      ["2026-12-30 13:45", "2026-12-30 13:45:00"],
      ["now", "now"],
    ],
    interval: [
      [" 2 hours 30 min ", "2 hours 30 min"],
      ["1.5 days", "1.5 days"],
      ["2h", "2h"],
      ["90", "90"],
      ["1 04:05", "1 04:05"],
      ["1-2", "1-2"],
      ["@ 1 day ago", "@ 1 day ago"],
      ["P1Y2M3DT4H5M6.5S", "P1Y2M3DT4H5M6.5S"],
    ],
    uuid: [
      ["{A0EEBC99-9C0B-4EF8-BB6D-6BB9BD380A11}", "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11"],
      ["a0eebc999c0b4ef8bb6d6bb9bd380a11", "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11"],
    ],
    bytea: [
      ["\\xDE AD", "\\xdead"],
      ["", "\\x"],
    ],
    json: [[' {"a":1} ', ' {"a":1} ']],
    text: [["  kept  ", "  kept  "]],
    "integer[]": [
      [" { 1 , null , +3 } ", "{1,NULL,3}"],
      ["[0:1] = {1,2}", "[0:1]={1,2}"],
    ],
    "text[]": [
      ['{ a b , "c" }', '{"a b",c}'],
      ["{a\\,b,\\NULL,x\\ }", '{"a,b","NULL","x "}'],
    ],
    "boolean[]": [["{true,no}", "{t,f}"]],
  }
  for (const [name, cases] of Object.entries(accepted)) {
    test(`${name} is normalised`, () => {
      const codec = codecOf(name as TypeName)
      for (const [input, encoded] of cases) {
        assert.equal(codec.encode(input), encoded, input)
        assert.equal(codec.encode(encoded), encoded)
      }
    })
  }

  const refused: Partial<Record<TypeName, string[]>> = {
    boolean: ["", "o", "maybe", "2"],
    integer: ["", "abc", "1.5", "1e3", "1 2", "0x1f", "--1", "NaN"],
    numeric: ["", ".", "abc", "1,5", "1e", "e5", "-NaN", "1.2.3"],
    real: ["", "abc"],
    date: ["", "abc", "2026-02-29", "1900-02-29", "2026-13-01", "2026-00-01", "2026-01-00"].concat([
      "0000-01-01",
      "01/02/2026",
      "26-01-01",
      "2026-01-01 10:00",
      "today BC",
    ]),
    time: ["", "abc", "25:00", "24:01", "12:60", "12:00:61", "12", "12:5"],
    timestamp: ["", "abc", "2026-02-30 10:00", "2026-01-01 25:00", "2026-01-01 abc"],
    timestamptz: ["", "abc", "2026-01-01 10:00 +1:2:3", "2026-01-01 10:00 ?"],
    interval: [
      "",
      "abc",
      "1 dya",
      "1 2 3",
      "P",
      "PT",
      "P1H",
      "1 day -",
      "1day2hours",
      "-.5 days",
      "1:60",
      "ago",
    ],
    uuid: [
      "",
      "abc",
      "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a1",
      "{a0eebc999c0b4ef8bb6d6bb9bd380a11",
    ].concat(["g0eebc999c0b4ef8bb6d6bb9bd380a11"]),
    bytea: ["deadbeef", "\\x0", "\\x0g", "\\"],
    json: ["", "{a: 1}", "{'a': 1}", "[1,]", "undefined", "01"],
    jsonb: ["abc"],
    "integer[]": [
      "",
      "1,2",
      "{1,2",
      "{1,,2}",
      "{1,}",
      "{1}}",
      "{{1,2},{3}}",
      "{1,{2}}",
      "{{1},NULL}",
    ].concat(["{{}}", "{{{{{{{1}}}}}}}"]),
    "text[]": ['{a"b"}', '{"a"b}', '{"a}', "{a{b}"],
  }
  for (const [name, inputs] of Object.entries(refused)) {
    test(`${name} refuses what is not one`, () => {
      for (const input of inputs) {
        const quoted = JSON.stringify(input).replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")
        const type = name.replace(/[[\]]/g, "\\$&")
        refuses(
          codecOf(name as TypeName),
          input,
          new RegExp(`^${quoted} is not a valid ${type}\\. `),
        )
      }
    })
  }

  test("messages say what to write", () => {
    refuses(
      codecOf("integer"),
      "abc",
      '"abc" is not a valid integer. Write a whole number, such as 42.',
    )
    refuses(codecOf("bytea"), "x".repeat(50), /^"x{40}…" is not a valid bytea/)
  })

  test("numbers out of range are refused, with the range", () => {
    refuses(
      codecOf("smallint"),
      "32768",
      '"32768" is out of range for smallint. It goes from -32768 to 32767.',
    )
    refuses(codecOf("smallint"), "-32769", /out of range/)
    refuses(codecOf("integer"), "2147483648", /out of range/)
    refuses(codecOf("bigint"), "9223372036854775808", /out of range/)
    refuses(codecOf("bigint"), "-9223372036854775809", /out of range/)
    refuses(codecOf("real"), "1e39", /out of range for real\. .* closer to zero/)
    refuses(codecOf("real"), "1e-50", /out of range for real\. .* further from zero/)
    refuses(codecOf("double precision"), "-1e309", /out of range/)
  })

  test("a time zone that would be lost is refused", () => {
    refuses(
      codecOf("timestamp"),
      "2026-12-30 13:45+02",
      'A timestamp has no time zone, so "2026-12-30 13:45+02" would lose its own. Remove "+02".',
    )
  })

  test("the character that PostgreSQL cannot store is refused", () => {
    refuses(codecOf("text"), "a\0b", /cannot store the character U\+0000 in text/)
    refuses(codecOf("varchar"), "\0", /in varchar/)
  })

  test("an array names the element at fault", () => {
    refuses(
      codecOf("integer[]"),
      "{{1,2},{x,4}}",
      'Element 3: "x" is not a valid integer. Write a whole number, such as 42.',
    )
  })
})

describe("types of the catalog", () => {
  const status = { kind: "enum", oid: 50_000, arrayOid: 50_001, name: "order_status" } as const
  const labels = ["pending", "paid", "on hold"]

  test("a registry can start with the types of a connection", () => {
    const types = createTypeRegistry([{ ...status, labels: ["paid"] }])
    assert.equal(types.codec(status.oid).typeName, "order_status")
    assert.equal(types.codec(status.arrayOid).typeName, "order_status[]")
    assert.equal(types.codec(23).typeName, "integer")
  })

  test("an enum accepts its labels only", () => {
    const types = createTypeRegistry()
    assert.equal(types.codec(status.oid).kind, "unknown")
    types.define({ ...status, labels })
    const codec = types.codec(status.oid)
    assert.equal(codec.kind, "enum")
    assert.deepEqual(codec.decode("paid"), text("enum", "paid"))
    assert.equal(codec.encode("on hold"), "on hold")
    refuses(
      codec,
      "Paid",
      '"Paid" is not a valid order_status. Choose one of: pending, paid, on hold.',
    )
    const array = types.codec(status.arrayOid)
    assert.equal(array.typeName, "order_status[]")
    assert.equal(array.encode("{paid, on hold,NULL}"), '{paid,"on hold",NULL}')
    refuses(array, "{payed}", /^Element 1: "payed" is not a valid order_status/)
  })

  test("long and empty lists of labels give readable messages", () => {
    const types = createTypeRegistry()
    types.define({ ...status, labels: Array.from({ length: 12 }, (_, index) => `l${index}`) })
    refuses(types.codec(status.oid), "x", /l8, l9, …$/)
    types.define({ ...status, labels: [] })
    refuses(types.codec(status.oid), "x", /This type has no labels\.$/)
  })

  test("a type defined again replaces the first, for its array and its domains too", () => {
    const types = createTypeRegistry()
    types.define({ ...status, labels })
    types.define({ kind: "domain", oid: 50_010, arrayOid: 0, name: "state", baseOid: status.oid })
    types.define({ ...status, labels: [...labels, "lost"] })
    assert.equal(types.codec(status.oid).encode("lost"), "lost")
    assert.equal(types.codec(status.arrayOid).encode("{lost}"), "{lost}")
    assert.equal(types.codec(50_010).encode("lost"), "lost")
  })

  test("a domain behaves like its base, under its own name", () => {
    const types = createTypeRegistry()
    // The outer domain comes first: the catalog lists types in any order.
    types.define({ kind: "domain", oid: 50_021, arrayOid: 0, name: "small_age", baseOid: 50_020 })
    types.define({ kind: "domain", oid: 50_020, arrayOid: 50_022, name: "age", baseOid: 21 })
    const age = types.codec(50_020)
    assert.equal(age.kind, "number")
    assert.deepEqual(age.decode("42"), text("number", "42"))
    assert.equal(age.encode("+42"), "42")
    refuses(age, "abc", /^age: "abc" is not a valid smallint/)
    assert.equal(types.codec(50_021).encode("042"), "42")
    assert.equal(types.codec(50_022).encode("{042,null}"), "{42,NULL}")
  })

  test("any other type is text, in arrays too", () => {
    const types = createTypeRegistry()
    types.define({ kind: "other", oid: 50_030, arrayOid: 50_031, name: "address" })
    assert.deepEqual(types.codec(50_030).decode('(a,"b c")'), text("text", '(a,"b c")'))
    assert.deepEqual(types.codec(50_031).decode('{"(a,\\"b c\\")"}'), {
      kind: "array",
      bounds: "",
      elements: [text("text", '(a,"b c")')],
    })
    types.define({ kind: "other", oid: 50_032, arrayOid: 50_033, name: "zone", delimiter: ";" })
    assert.equal(types.codec(50_033).encode("{1,2;3}"), "{1,2;3}")
  })

  test("a type without an array type does not take the place of another", () => {
    const types = createTypeRegistry()
    types.define({ kind: "domain", oid: 50_040, arrayOid: 0, name: "lonely", baseOid: 25 })
    assert.equal(types.codec(0).kind, "unknown")
  })

  test("registries do not share their types", () => {
    createTypeRegistry().define({ ...status, labels })
    assert.equal(createTypeRegistry().codec(status.oid).kind, "unknown")
  })
})

describe("the OID of a type by its name", () => {
  const types = createTypeRegistry([
    { kind: "enum", oid: 50_100, arrayOid: 50_101, name: "order_status", labels: ["paid"] },
    { kind: "other", oid: 50_102, arrayOid: 0, name: 'sales."Zone"' },
  ])
  for (const [name, expected] of [
    ["date", 1082],
    ["int", 23],
    ["INTEGER", 23],
    ["pg_catalog.int4", 23],
    ["bigint[]", 1016],
    ["int array", 1007],
    ["varchar(20)", 1043],
    ["varchar(20)[][3]", 1015],
    ["character  varying (20)", 1043],
    ["numeric(10, 2)", 1700],
    ["double precision", 701],
    ["timestamp(3) with time zone", 1184],
    ["timestamptz", 1184],
    ["char", 1042],
    ['"char"', 18],
    ["inet", 869],
    ["Order_Status", 50_100],
    ["public.order_status[]", 50_101],
    ['Sales."Zone"', 50_102],
    ['sales."Zone"[]', null],
    ['sales."zone"', null],
    ["datetime", null],
    ["", null],
  ] as const) {
    test(name === "" ? "nothing" : name, () => assert.equal(types.oid(name), expected))
  }
})
