// Values of every type of MySQL and MariaDB, as they are typed and as the servers give them back.
import type { LoginServer } from "../../helpers/login-servers.ts"

/** A type, with two values as they are typed, and as they are read. */
export interface Sample {
  /** The type as `CREATE TABLE` has it. */
  readonly type: string
  readonly typed: string
  readonly read: string
  /** The value that replaces the first one. */
  readonly edited: string
  readonly readAgain: string
  /** The name of the type for the interface, when it is not `type`. */
  readonly name: string
}

function sample(type: string, typed: string, edited: string, name = type): Sample {
  return { type, typed, read: typed, edited, readAgain: edited, name }
}

/** A sample whose values are not read as they were typed. */
function rewritten(
  type: string,
  [typed, read]: readonly [string, string],
  [edited, readAgain]: readonly [string, string],
  name = type,
): Sample {
  return { type, typed, read, edited, readAgain, name }
}

/** A point as the servers store it: no SRID, then its WKB. */
const point = (x: string, y: string) => `\\x000000000101000000${x}${y}`
const one = "000000000000f03f"
const two = "0000000000000040"

// The second value is always near the first one, to show that only the exact one is found.
const common: readonly Sample[] = [
  sample("tinyint", "-128", "-127"),
  sample("tinyint unsigned", "255", "254"),
  rewritten("tinyint(1)", ["true", "t"], ["no", "f"], "boolean"),
  rewritten("boolean", ["5", "5"], ["1", "t"]),
  sample("smallint", "-32768", "32767"),
  sample("smallint unsigned", "65535", "65534"),
  sample("mediumint", "-8388608", "-8388607"),
  sample("mediumint unsigned", "16777215", "16777214"),
  sample("int", "-2147483648", "-2147483647"),
  sample("int unsigned", "4294967295", "4294967294"),
  rewritten("int(5) unsigned zerofill", ["42", "00042"], ["43", "00043"], "int unsigned"),
  sample("bigint", "-9223372036854775808", "-9223372036854775807"),
  sample("bigint unsigned", "18446744073709551615", "18446744073709551614"),
  sample("decimal(10,2)", "-12345678.90", "-12345678.91"),
  sample(
    "decimal(65,30)",
    "12345678901234567890123456789012345.123456789012345678901234567890",
    "12345678901234567890123456789012345.123456789012345678901234567891",
  ),
  sample("float", "0.1", "0.10000001"),
  rewritten("float", ["16777216", "16777216"], ["3.4028235e38", "3.4028235e+38"]),
  rewritten("float(7,2)", ["1.5", "1.50"], ["1.51", "1.51"], "float"),
  sample("double", "0.1", "0.10000000000000002"),
  rewritten("double", ["1e300", "1e+300"], ["-0.5e-7", "-5e-8"]),
  rewritten("double(7,2)", ["1.5", "1.50"], ["1.51", "1.51"], "double"),
  sample("bit(1)", "1", "0"),
  rewritten("bit(10)", ["101", "0000000101"], ["0b111", "0000000111"]),
  sample("bit(64)", "1".repeat(64), `${"1".repeat(63)}0`),
  sample("date", "2026-12-31", "2026-12-30"),
  sample("time", "-838:59:59", "-838:59:58"),
  sample("time(6)", "10:20:30.123456", "10:20:30.123457"),
  sample("datetime", "2026-12-31 10:20:30", "2026-12-31 10:20:31"),
  sample("datetime(6)", "2026-12-31 10:20:30.123456", "2026-12-31 10:20:30.123457"),
  rewritten(
    "timestamp(3) null",
    ["2026-12-31 10:20:30.123", "2026-12-31 10:20:30.123"],
    ["2026-12-31", "2026-12-31 00:00:00.000"],
    "timestamp(3)",
  ),
  sample("year", "2026", "0000"),
  sample("char(5)", "abc", "ABC"),
  sample("varchar(20)", "é 🐬'\\", "e 🐬'\\"),
  sample("varchar(21)", "a", "a "),
  sample("varchar(22) character set latin1", "é", "É", "varchar(22)"),
  sample("tinytext", "a", "A"),
  sample("text", "", " "),
  sample("mediumtext", "a\nb", "a\n\nb"),
  sample("longtext", "\\x41", "A"),
  sample("binary(2)", "\\x0000", "\\x0001"),
  sample("varbinary(20)", "\\x00ff27", "\\x"),
  sample("tinyblob", "\\x61", "\\x41"),
  sample("blob", "\\x", "\\x00"),
  sample("mediumblob", "\\xc328", "\\xc329"),
  sample("longblob", "\\x5c", "\\x27"),
  rewritten("enum('Small','it''s','a,b')", ["small", "Small"], ["it's", "it's"], "enum"),
  rewritten("set('a','b','c')", ["c,a", "a,c"], ["", ""], "set"),
  rewritten(
    "json",
    ['{"a": 1, "b": [true, null, "é"]}', '{"a": 1, "b": [true, null, "é"]}'],
    ['{"a": 1.5, "b": [true, null, "e"]}', '{"a": 1.5, "b": [true, null, "e"]}'],
  ),
  sample("point", point(one, two), point(two, one), "geometry"),
  sample("geometry", point(one, one), point(one, two)),
]

const ofMariadb: readonly Sample[] = [
  sample("uuid", "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11", "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a12"),
  sample("inet4", "192.168.0.1", "192.168.0.2"),
  sample("inet6", "2001:db8::1", "::1"),
]

/** Only the last version of each has it. MariaDB gives it the type of any bytes. */
const vector = (name: string) =>
  sample("vector(2)", "\\x0000803f00000040", "\\x0000803f0000803f", name)

/** A sample of each type that a server has. */
export function samplesOf({ version: { image, isMariaDb } }: LoginServer): readonly Sample[] {
  const samples = [...common, ...(isMariaDb ? ofMariadb : [])]
  if (image === "mysql:9") {
    return [...samples, vector("vector")]
  }
  return image === "mariadb:11" ? [...samples, vector("varbinary(8)")] : samples
}
