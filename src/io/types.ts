/** OID of `boolean`. */
export const boolOid = 16

const json = 114
const jsonb = 3802
const numbers = new Set([20, 21, 23, 700, 701, 1700])

/** Array type OID to element type OID, for the built-in types. */
const elements = new Map([
  [199, json],
  [1000, boolOid],
  [1001, 17], // bytea
  [1002, 18], // "char"
  [1003, 19], // name
  [1005, 21], // int2
  [1007, 23], // int4
  [1009, 25], // text
  [1014, 1042], // char(n)
  [1015, 1043], // varchar
  [1016, 20], // int8
  [1021, 700], // float4
  [1022, 701], // float8
  [1028, 26], // oid
  [1041, 869], // inet
  [1115, 1114], // timestamp
  [1182, 1082], // date
  [1183, 1083], // time
  [1185, 1184], // timestamptz
  [1187, 1186], // interval
  [1231, 1700], // numeric
  [1270, 1266], // timetz
  [2951, 2950], // uuid
  [3807, jsonb],
])

/** Whether the type is an integer, a float or `numeric`. */
export function isNumber(typeOid: number): boolean {
  return numbers.has(typeOid)
}

/** Whether the type is `json` or `jsonb`. */
export function isJson(typeOid: number): boolean {
  return typeOid === json || typeOid === jsonb
}

/** The element type of a built-in array type, or `undefined` for any other type. */
export function elementOidOf(typeOid: number): number | undefined {
  return elements.get(typeOid)
}

/** Whether the text is a number in JSON, and so in SQL: `NaN` and `Infinity` are not. */
export function isNumberText(text: string): boolean {
  return /^-?(0|[1-9]\d*)(\.\d+)?(e[+-]?\d+)?$/i.test(text)
}
