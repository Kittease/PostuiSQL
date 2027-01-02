// What to say when a server offers encryption and the connection has to go without. Every engine whose
// servers can encrypt says it in the same words.

/** What `Connection.warnings` says when `sslmode=prefer` went on without the encryption it was offered. */
export function unencryptedWarning(reason: string): string {
  return `PostuiSQL connected without encryption, which sslmode=require would refuse. ${reason}`
}

/** Why TLS failed, on one line. Node puts a number, the name of a C file and a line feed around it. */
export function tlsFailure(error: Error): string {
  return "reason" in error && typeof error.reason === "string" ? error.reason : error.message.trim()
}
