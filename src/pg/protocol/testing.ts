// Bytes a server sends and the messages they stand for, shared by the tests of the parser and by
// the program that runs it as a native executable.
import type { BackendMessage } from "./messages.ts"

/** A message as the server sends it. */
export interface MessageFixture {
  readonly name: string
  readonly bytes: Buffer
  /** What it decodes to, or null when it must become a `protocolError` that is not fatal. */
  readonly message: BackendMessage | null
}

/** Reads a text whose characters are bytes, so that `\xc3\xa9` is an `é` in UTF-8. */
function raw(text: string): Buffer {
  return Buffer.from(text, "latin1")
}

function fixture(name: string, bytes: string, message: BackendMessage | null): MessageFixture {
  return { name, bytes: raw(bytes), message }
}

/** Every message of the module at least once, written by hand from the protocol documentation. */
export const messageFixtures: readonly MessageFixture[] = [
  fixture("AuthenticationOk", "R\x00\x00\x00\x08\x00\x00\x00\x00", { type: "authenticationOk" }),
  fixture("AuthenticationKerberosV5", "R\x00\x00\x00\x08\x00\x00\x00\x02", {
    type: "authenticationKerberosV5",
  }),
  fixture("AuthenticationCleartextPassword", "R\x00\x00\x00\x08\x00\x00\x00\x03", {
    type: "authenticationCleartextPassword",
  }),
  fixture("AuthenticationMD5Password", "R\x00\x00\x00\x0c\x00\x00\x00\x05\x01\x00\xfe\xff", {
    type: "authenticationMd5Password",
    salt: raw("\x01\x00\xfe\xff"),
  }),
  fixture("AuthenticationGSS", "R\x00\x00\x00\x08\x00\x00\x00\x07", { type: "authenticationGss" }),
  fixture("AuthenticationGSSContinue", "R\x00\x00\x00\x0a\x00\x00\x00\x08\x60\x00", {
    type: "authenticationGssContinue",
    data: raw("\x60\x00"),
  }),
  fixture("AuthenticationSSPI", "R\x00\x00\x00\x08\x00\x00\x00\x09", {
    type: "authenticationSspi",
  }),
  fixture(
    "AuthenticationSASL",
    "R\x00\x00\x00\x2a\x00\x00\x00\x0aSCRAM-SHA-256-PLUS\0SCRAM-SHA-256\0\0",
    { type: "authenticationSasl", mechanisms: ["SCRAM-SHA-256-PLUS", "SCRAM-SHA-256"] },
  ),
  fixture("AuthenticationSASLContinue", "R\x00\x00\x00\x0d\x00\x00\x00\x0br=abc", {
    type: "authenticationSaslContinue",
    data: raw("r=abc"),
  }),
  fixture("AuthenticationSASLFinal", "R\x00\x00\x00\x0e\x00\x00\x00\x0cv=AAA=", {
    type: "authenticationSaslFinal",
    data: raw("v=AAA="),
  }),
  fixture("an unknown authentication method", "R\x00\x00\x00\x08\x00\x00\x00\x63", null),
  fixture("ParameterStatus", "S\x00\x00\x00\x18server_version\x0018.1\0", {
    type: "parameterStatus",
    name: "server_version",
    value: "18.1",
  }),
  fixture("ParameterStatus with an empty value", "S\x00\x00\x00\x08ab\0\0", {
    type: "parameterStatus",
    name: "ab",
    value: "",
  }),
  fixture("BackendKeyData", "K\x00\x00\x00\x0c\x00\x00\x01\x02\xde\xad\xbe\xef", {
    type: "backendKeyData",
    processId: 258,
    secretKey: raw("\xde\xad\xbe\xef"),
  }),
  fixture("ReadyForQuery, idle", "Z\x00\x00\x00\x05I", {
    type: "readyForQuery",
    transactionState: "idle",
  }),
  fixture("ReadyForQuery, in a transaction", "Z\x00\x00\x00\x05T", {
    type: "readyForQuery",
    transactionState: "in-transaction",
  }),
  fixture("ReadyForQuery, in a failed transaction", "Z\x00\x00\x00\x05E", {
    type: "readyForQuery",
    transactionState: "failed",
  }),
  fixture("ReadyForQuery with an unknown state", "Z\x00\x00\x00\x05?", null),
  fixture(
    "RowDescription",
    "T\x00\x00\x00\x36\x00\x02" +
      "total\0\x00\x00\x40\x01\x00\x03\x00\x00\x06\xa4\xff\xff\x00\x0a\x00\x06\x00\x00" +
      "\xc3\xa9t\xc3\xa9\0\x00\x00\x00\x00\x00\x00\xff\xff\xff\xfe\x00\x04\xff\xff\xff\xff\x00\x00",
    {
      type: "rowDescription",
      fields: [
        { name: "total", typeOid: 1700, typeModifier: 655366, tableOid: 16385, columnNumber: 3 },
        { name: "été", typeOid: 4294967294, typeModifier: -1, tableOid: 0, columnNumber: 0 },
      ],
    },
  ),
  fixture("RowDescription without fields", "T\x00\x00\x00\x06\x00\x00", {
    type: "rowDescription",
    fields: [],
  }),
  fixture("RowDescription cut short", "T\x00\x00\x00\x0a\x00\x01id\0\x00", null),
  fixture(
    "DataRow with NULL, empty text and multi-byte text",
    "D\x00\x00\x00\x24\x00\x05" +
      "\x00\x00\x00\x0242\xff\xff\xff\xff\x00\x00\x00\x00" +
      "\x00\x00\x00\x02\xc3\xa9\x00\x00\x00\x06\xf0\x9f\x98\x80\xc2\xa0",
    { type: "dataRow", row: ["42", null, "", "é", "😀\u00a0"] },
  ),
  fixture("DataRow without values", "D\x00\x00\x00\x06\x00\x00", { type: "dataRow", row: [] }),
  fixture("DataRow longer than its body", "D\x00\x00\x00\x0c\x00\x01\x00\x00\x00\x0942", null),
  fixture("DataRow with a negative length", "D\x00\x00\x00\x0a\x00\x01\xff\xff\xff\xfe", null),
  fixture("DataRow shorter than its body", "D\x00\x00\x00\x08\x00\x0042", null),
  fixture("CommandComplete", "C\x00\x00\x00\x0dSELECT 3\0", {
    type: "commandComplete",
    command: "SELECT 3",
  }),
  fixture("CommandComplete without its zero byte", "C\x00\x00\x00\x0cSELECT 3", null),
  fixture("EmptyQueryResponse", "I\x00\x00\x00\x04", { type: "emptyQueryResponse" }),
  fixture(
    "ErrorResponse with every field, and one that does not exist",
    "E\x00\x00\x00\xafSERREUR\0VERROR\0C23505\0Mcl\xc3\xa9 en double\0DKey (id)=(1).\0HTry 2.\0" +
      "P15\0p7\0qselect 1\0Wfunction f\0spublic\0torders\0cid\0dint4\0norders_pkey\0" +
      "Fnbtinsert.c\0L666\0R_bt_check_unique\0?new\0\0",
    {
      type: "errorResponse",
      fields: {
        severity: "ERROR",
        localizedSeverity: "ERREUR",
        code: "23505",
        message: "clé en double",
        detail: "Key (id)=(1).",
        hint: "Try 2.",
        position: 15,
        internalPosition: 7,
        internalQuery: "select 1",
        where: "function f",
        schema: "public",
        table: "orders",
        column: "id",
        dataType: "int4",
        constraint: "orders_pkey",
        file: "nbtinsert.c",
        line: 666,
        routine: "_bt_check_unique",
      },
    },
  ),
  fixture("NoticeResponse with few fields", "N\x00\x00\x00\x18SNOTICE\0C00000\0Mhi\0\0", {
    type: "noticeResponse",
    fields: {
      severity: "NOTICE",
      localizedSeverity: "NOTICE",
      code: "00000",
      message: "hi",
      detail: null,
      hint: null,
      position: null,
      internalPosition: null,
      internalQuery: null,
      where: null,
      schema: null,
      table: null,
      column: null,
      dataType: null,
      constraint: null,
      file: null,
      line: null,
      routine: null,
    },
  }),
  fixture("ErrorResponse without its last zero byte", "E\x00\x00\x00\x08Mhi\0", null),
  fixture("ParseComplete", "1\x00\x00\x00\x04", { type: "parseComplete" }),
  fixture("BindComplete", "2\x00\x00\x00\x04", { type: "bindComplete" }),
  fixture("CloseComplete", "3\x00\x00\x00\x04", { type: "closeComplete" }),
  fixture("NoData", "n\x00\x00\x00\x04", { type: "noData" }),
  fixture("PortalSuspended", "s\x00\x00\x00\x04", { type: "portalSuspended" }),
  fixture("ParameterDescription", "t\x00\x00\x00\x0e\x00\x02\x00\x00\x00\x17\xff\xff\xff\xfe", {
    type: "parameterDescription",
    typeOids: [23, 4294967294],
  }),
  fixture("NotificationResponse", "A\x00\x00\x00\x12\x00\x00\x01\x02jobs\0done\0", {
    type: "notificationResponse",
    processId: 258,
    channel: "jobs",
    payload: "done",
  }),
  fixture("CopyInResponse", "G\x00\x00\x00\x0b\x00\x00\x02\x00\x00\x00\x00", {
    type: "copyInResponse",
    formats: { format: "text", columnFormats: ["text", "text"] },
  }),
  fixture("CopyOutResponse", "H\x00\x00\x00\x09\x01\x00\x01\x00\x01", {
    type: "copyOutResponse",
    formats: { format: "binary", columnFormats: ["binary"] },
  }),
  fixture("CopyData", "d\x00\x00\x00\x081\t2\n", { type: "copyData", data: raw("1\t2\n") }),
  fixture("CopyDone", "c\x00\x00\x00\x04", { type: "copyDone" }),
  fixture("CopyOutResponse with an unknown format", "H\x00\x00\x00\x07\x02\x00\x00", null),
  fixture(
    "a message of unknown type that looks like others",
    "v\x00\x00\x00\x09Z\x00\x00\x00\x05",
    null,
  ),
]
